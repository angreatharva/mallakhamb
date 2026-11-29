/**
 * The certificate template library (docs/participation-certificates-plan.md §1, §3, §4).
 *
 * Upload (PDF, PNG or JPEG) → canonical one-page PDF + proposed fields →
 * the Super Admin adjusts the boxes → sample preview → Verify (locks it) →
 * meets can use it. Changing a verified template = Duplicate (new draft).
 *
 * @module services/certificates/certificate-template.service
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const { PDFDocument } = require('pdf-lib');
const CertificateTemplate = require('../../models/CertificateTemplate');
const CertificateMeet = require('../../models/CertificateMeet');
const { ValidationError, NotFoundError, BusinessRuleError } = require('../../errors');
const { BINDINGS, catalogue, APPARATUS } = require('./certificate-bindings');
const { FONT_FILES, FONT_LABELS, render } = require('./certificate-renderer');
const { detect } = require('./certificate-detector');

const MAX_BYTES = 8 * 1024 * 1024;
const WARN_BYTES = 2 * 1024 * 1024;
const A4_WIDTH_PT = 595.28;

function sniff(buffer) {
  if (!buffer || buffer.length < 8) return null;
  if (buffer.slice(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buffer[0] === 0x89 && buffer.slice(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  return null;
}

/** Any upload → one-page PDF bytes (+ what it was). */
async function canonicalPdf(buffer) {
  const type = sniff(buffer);
  if (!type) throw new ValidationError('Upload a PDF, PNG or JPEG file');
  if (type === 'application/pdf') {
    let src;
    try {
      src = await PDFDocument.load(buffer, { ignoreEncryption: true });
    } catch (error) {
      throw new ValidationError(`That PDF could not be read: ${error.message}`);
    }
    if (src.getPageCount() < 1) throw new ValidationError('That PDF has no pages');
    if (src.getPageCount() === 1) return { kind: 'pdf', contentType: type, pdf: Buffer.from(buffer), pages: 1 };
    const out = await PDFDocument.create();
    const [page] = await out.copyPages(src, [0]);
    out.addPage(page);
    return { kind: 'pdf', contentType: type, pdf: Buffer.from(await out.save()), pages: src.getPageCount() };
  }
  // An image becomes a page at A4 width, aspect kept.
  const doc = await PDFDocument.create();
  const image = type === 'image/png' ? await doc.embedPng(buffer) : await doc.embedJpg(buffer);
  const scale = A4_WIDTH_PT / image.width;
  const width = A4_WIDTH_PT;
  const height = image.height * scale;
  const page = doc.addPage([width, height]);
  page.drawImage(image, { x: 0, y: 0, width, height });
  return { kind: 'image', contentType: type, pdf: Buffer.from(await doc.save()), pages: 1 };
}

const isId = (id) => mongoose.isValidObjectId(String(id || ''));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v));

/** Check and normalise a field list against the catalogue and the page. */
function cleanFields(fields, page) {
  if (!Array.isArray(fields)) throw new ValidationError('fields must be a list');
  if (fields.length > 30) throw new ValidationError('A template can have at most 30 fields');
  const keys = new Set();
  const rectOf = (r, where) => {
    const rect = { x: num(r?.x), y: num(r?.y), w: num(r?.w), h: num(r?.h) };
    if (Object.values(rect).some((v) => !Number.isFinite(v))) throw new ValidationError(`${where}: box is missing`);
    if (rect.w < 1 || rect.h < 1) throw new ValidationError(`${where}: box is too small`);
    if (rect.x < -1 || rect.y < -1 || rect.x + rect.w > page.width + 1 || rect.y + rect.h > page.height + 1) {
      throw new ValidationError(`${where}: box is outside the page`);
    }
    return Object.fromEntries(Object.entries(rect).map(([k, v]) => [k, Math.round(v * 10) / 10]));
  };
  return fields.map((f, i) => {
    const where = f?.label || f?.key || `Field ${i + 1}`;
    const b = BINDINGS[f?.bind];
    if (!b) throw new ValidationError(`${where}: unknown value "${f?.bind}"`);
    const type = b.kind;
    let key = String(f.key || `${f.bind}`).replace(/[^\w.-]/g, '').slice(0, 40) || `field${i + 1}`;
    while (keys.has(key)) key = `${key}_${i}`;
    keys.add(key);
    const base = {
      key,
      type,
      bind: f.bind,
      label: String(f.label || b.label).slice(0, 60),
      color: /^#[0-9a-fA-F]{6}$/.test(f.color || '') ? f.color : '#2E2A7A',
    };
    if (type === 'text') {
      const size = Math.min(200, Math.max(4, num(f.size) || 28));
      return {
        ...base,
        rect: rectOf(f.rect, where),
        font: FONT_FILES[f.font] ? f.font : 'poppins-600',
        size,
        minSize: Math.min(size, Math.max(4, num(f.minSize) || Math.round(size * 0.55))),
        align: ['left', 'center', 'right'].includes(f.align) ? f.align : 'left',
        case: ['as-is', 'upper', 'title'].includes(f.case) ? f.case : 'title',
      };
    }
    const allowed = new Set(b.values.map((v) => v.value));
    const options = (f.options || []).map((o, j) => {
      if (!allowed.has(o?.value)) throw new ValidationError(`${where}: option ${j + 1} must be one of ${[...allowed].join(', ')}`);
      return { label: String(o.label || o.value).slice(0, 40), value: o.value, rect: rectOf(o.rect, `${where} / ${o.label || o.value}`) };
    });
    if (!options.length) throw new ValidationError(`${where}: add at least one option`);
    return {
      ...base,
      mode: ['strike', 'circle', 'tick'].includes(f.mode) ? f.mode : 'strike',
      multi: !!b.multi,
      whenNoMatch: f.whenNoMatch === 'leave' ? 'leave' : 'strike-all',
      thickness: Math.min(12, Math.max(0.5, num(f.thickness) || 2)),
      options,
    };
  });
}

/** Sample players for the verify step. */
const SAMPLES = [
  { label: 'Boy · Pole', snapshot: { fullName: 'Aarav Sanjay Patil', firstName: 'Aarav', lastName: 'Patil', teamName: 'Shree Samarth Vyayam Mandir', coachName: 'Sandeep Kale', gender: 'Male', ageGroup: 'Under12', ageGroupLabel: 'Under 12', apparatus: [APPARATUS.pole] } },
  { label: 'Girl · Rope', snapshot: { fullName: 'Sanvi Deshpande', firstName: 'Sanvi', lastName: 'Deshpande', teamName: 'Sane Guruji Arogya Mandir', coachName: 'Neha Joshi', gender: 'Female', ageGroup: 'Under14', ageGroupLabel: 'Under 14', apparatus: [APPARATUS.rope] } },
  { label: 'Two apparatus', snapshot: { fullName: 'Ishaan Kulkarni', firstName: 'Ishaan', lastName: 'Kulkarni', teamName: 'Dadar Mallakhamb Kendra', coachName: 'Rahul Shinde', gender: 'Male', ageGroup: 'Above16', ageGroupLabel: 'Above 16', apparatus: [APPARATUS.pole, APPARATUS.hanging] } },
];

class CertificateTemplateService {
  constructor({ logger, correctionService = null }) {
    this.logger = logger;
    this.corrections = correctionService;
  }

  catalogue() {
    return {
      bindings: catalogue(),
      fonts: Object.keys(FONT_FILES).map((key) => ({ key, label: FONT_LABELS[key] })),
      limits: { maxBytes: MAX_BYTES, warnBytes: WARN_BYTES },
    };
  }

  _summary(t) {
    const o = t.toObject ? t.toObject() : t;
    delete o.pdf;
    return o;
  }

  async list() {
    const rows = await CertificateTemplate.find({ status: { $ne: 'archived' } }).sort({ updatedAt: -1 }).lean();
    const used = await CertificateMeet.aggregate([
      { $match: { template: { $in: rows.map((r) => r._id) } } },
      { $group: { _id: '$template', meets: { $sum: 1 } } },
    ]);
    const usage = new Map(used.map((u) => [String(u._id), u.meets]));
    return rows.map((r) => ({ ...r, meets: usage.get(String(r._id)) || 0 }));
  }

  async get(id) {
    if (!isId(id)) throw new NotFoundError('Certificate template', id);
    const t = await CertificateTemplate.findById(id).lean();
    if (!t) throw new NotFoundError('Certificate template', id);
    return t;
  }

  async withPdf(id) {
    if (!isId(id)) throw new NotFoundError('Certificate template', id);
    const t = await CertificateTemplate.findById(id).select('+pdf').lean();
    if (!t) throw new NotFoundError('Certificate template', id);
    if (t.pdf && t.pdf.buffer) t.pdf = Buffer.from(t.pdf.buffer);
    return t;
  }

  async upload(actor, buffer, { name, fileName } = {}) {
    if (!buffer || !buffer.length) throw new ValidationError('The file is empty');
    if (buffer.length > MAX_BYTES) throw new ValidationError('The file is larger than 8 MB. Export a smaller PDF and try again.');
    const canon = await canonicalPdf(buffer);
    let detected = { page: null, fields: [], textFound: false };
    try {
      detected = await detect(canon.pdf);
    } catch (error) {
      this.logger.warn('Certificate field detection failed', { error: error.message });
    }
    const page = detected.page || await this._pageSize(canon.pdf);
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const t = await CertificateTemplate.create({
      name: String(name || fileName || 'Certificate').replace(/\.(pdf|png|jpe?g)$/i, '').slice(0, 120) || 'Certificate',
      status: 'draft',
      source: { kind: canon.kind, fileName: String(fileName || '').slice(0, 200), contentType: canon.contentType, sha256, size: buffer.length },
      pdf: canon.pdf,
      page,
      detectedBy: detected.fields.length ? 'text-layer' : 'manual',
      fields: detected.fields,
      createdBy: actor?.id || null,
    });
    this.logger.info('Certificate template uploaded', { id: String(t._id), fields: detected.fields.length, kind: canon.kind });
    const notes = [];
    if (buffer.length > WARN_BYTES) notes.push('This file is over 2 MB: every certificate download will be at least this size. A smaller export downloads faster on phones.');
    if (canon.pages > 1) notes.push(`The PDF had ${canon.pages} pages; only the first is used.`);
    if (!detected.fields.length) notes.push(canon.kind === 'image'
      ? 'Images have no text to read, so no fields were found. Add them with "Add field" and drag the boxes into place.'
      : 'No fields were recognised. Add them with "Add field" and drag the boxes into place.');
    return { template: this._summary(t), notes };
  }

  async _pageSize(pdf) {
    const doc = await PDFDocument.load(pdf, { ignoreEncryption: true });
    const { width, height } = doc.getPage(0).getSize();
    return { width, height };
  }

  async _draft(id) {
    const t = await CertificateTemplate.findById(id);
    if (!t) throw new NotFoundError('Certificate template', id);
    if (t.status !== 'draft') throw new BusinessRuleError('This template is verified and locked. Use "Duplicate & edit" to change it.');
    return t;
  }

  async update(actor, id, { name, fields } = {}) {
    if (!isId(id)) throw new NotFoundError('Certificate template', id);
    const t = await this._draft(id);
    if (name !== undefined) {
      const n = String(name || '').trim();
      if (!n) throw new ValidationError('Give the template a name');
      t.name = n.slice(0, 120);
    }
    if (fields !== undefined) t.fields = cleanFields(fields, t.page);
    await t.save();
    return this._summary(t);
  }

  async rename(actor, id, name) {
    if (!isId(id)) throw new NotFoundError('Certificate template', id);
    const n = String(name || '').trim();
    if (!n) throw new ValidationError('Give the template a name');
    const t = await CertificateTemplate.findByIdAndUpdate(id, { $set: { name: n.slice(0, 120) } }, { new: true }).lean();
    if (!t) throw new NotFoundError('Certificate template', id);
    return t;
  }

  /** Sample certificates as ONE PDF (one page per sample). `fields` lets the editor preview unsaved boxes. */
  async preview(id, { fields, outline = false, longestName = null } = {}) {
    const t = await this.withPdf(id);
    const useFields = fields ? cleanFields(fields, t.page) : t.fields;
    const samples = SAMPLES.map((s) => ({ snapshot: { ...s.snapshot } }));
    if (longestName) samples.push({ snapshot: { ...SAMPLES[0].snapshot, fullName: longestName, gender: 'Female', apparatus: [APPARATUS.rope, APPARATUS.pole] } });
    const meet = { name: 'Sample Competition', place: 'Mumbai', startDate: new Date('2026-12-12'), endDate: new Date('2026-12-13') };
    const { bytes, warnings } = await render({ pdf: t.pdf, fields: useFields }, samples, meet, { single: true, outline });
    return { bytes, warnings, samples: SAMPLES.map((s) => s.label).concat(longestName ? ['Longest name'] : []) };
  }

  async verify(actor, id) {
    if (!isId(id)) throw new NotFoundError('Certificate template', id);
    const t = await this._draft(id);
    if (!t.fields.some((f) => f.bind === 'player.fullName')) {
      throw new BusinessRuleError('Add a Player name field before verifying');
    }
    t.status = 'verified';
    t.verifiedBy = actor?.id || null;
    t.verifiedAt = new Date();
    await t.save();
    await this.corrections?.record?.({
      actor, entity: 'certificate_template', entityId: t._id, action: 'CERTIFICATE_TEMPLATE_VERIFIED', label: t.name, reason: 'Sample certificates checked',
    });
    return this._summary(t);
  }

  async duplicate(actor, id) {
    const src = await this.withPdf(id);
    const copy = await CertificateTemplate.create({
      // The version is shown next to the name everywhere; don't bake it in.
      name: String(src.name || 'Certificate').replace(/\s*\(v\d+\)$/, '').slice(0, 120),
      version: (src.version || 1) + 1,
      parent: src._id,
      status: 'draft',
      source: src.source,
      pdf: src.pdf,
      page: src.page,
      detectedBy: src.detectedBy,
      fields: src.fields,
      createdBy: actor?.id || null,
    });
    return this._summary(copy);
  }

  async archive(actor, id) {
    if (!isId(id)) throw new NotFoundError('Certificate template', id);
    const inUse = await CertificateMeet.exists({ template: id, enabled: true });
    if (inUse) throw new BusinessRuleError('A meet with certificates switched on uses this template. Switch it to another template first.');
    const t = await CertificateTemplate.findByIdAndUpdate(id, { $set: { status: 'archived' } }, { new: true }).lean();
    if (!t) throw new NotFoundError('Certificate template', id);
    return t;
  }
}

module.exports = CertificateTemplateService;
module.exports.cleanFields = cleanFields;
module.exports.canonicalPdf = canonicalPdf;
module.exports.sniff = sniff;
module.exports.SAMPLES = SAMPLES;
module.exports.MAX_BYTES = MAX_BYTES;
