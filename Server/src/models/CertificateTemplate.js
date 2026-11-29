/**
 * A participation-certificate template (docs/participation-certificates-plan.md §3).
 *
 * Whatever was uploaded (PDF, PNG or JPEG), what is kept is ONE canonical
 * one-page PDF plus a list of fields in PDF points (origin bottom-left, as
 * pdf-lib draws). The renderer and the editor only ever deal with that, so a
 * new certificate design needs no code: upload, adjust the boxes, verify.
 *
 * Field shapes:
 *   text   { key, type:'text', bind, rect:{x,y,w,h}, font, size, minSize, color, align, case }
 *   choice { key, type:'choice', bind, mode:'strike'|'circle'|'tick', multi,
 *            whenNoMatch:'strike-all'|'leave', color, thickness,
 *            options:[{ label, value, rect:{x,y,w,h} }] }
 *
 * `status` moves draft → verified once, by the Super Admin after looking at the
 * sample certificates. A verified template is locked: changing it means
 * "Duplicate & edit", which makes a new draft (`version` + 1, `parent`). Meets
 * keep the template they were set up with, so a certificate already issued is
 * re-rendered exactly as it was.
 *
 * @module models/CertificateTemplate
 */

const mongoose = require('mongoose');

const STATUSES = ['draft', 'verified', 'archived'];
const FIELD_TYPES = ['text', 'choice'];

const rectSchema = new mongoose.Schema({
  x: { type: Number, required: true },
  y: { type: Number, required: true },
  w: { type: Number, required: true, min: 1 },
  h: { type: Number, required: true, min: 1 },
}, { _id: false });

const optionSchema = new mongoose.Schema({
  label: { type: String, default: '' },
  value: { type: String, required: true },
  rect: { type: rectSchema, required: true },
}, { _id: false });

const fieldSchema = new mongoose.Schema({
  key: { type: String, required: true },
  type: { type: String, enum: FIELD_TYPES, required: true },
  bind: { type: String, required: true },
  label: { type: String, default: '' },
  // text
  rect: { type: rectSchema, default: undefined },
  font: { type: String, default: 'poppins-600' },
  size: { type: Number, default: 28, min: 4, max: 200 },
  minSize: { type: Number, default: 12, min: 4, max: 200 },
  align: { type: String, enum: ['left', 'center', 'right'], default: 'left' },
  case: { type: String, enum: ['as-is', 'upper', 'title'], default: 'title' },
  // shared
  color: { type: String, default: '#2E2A7A', match: /^#[0-9a-fA-F]{6}$/ },
  // choice
  mode: { type: String, enum: ['strike', 'circle', 'tick'], default: 'strike' },
  multi: { type: Boolean, default: false },
  whenNoMatch: { type: String, enum: ['strike-all', 'leave'], default: 'strike-all' },
  thickness: { type: Number, default: 2, min: 0.5, max: 12 },
  options: { type: [optionSchema], default: undefined },
}, { _id: false });

const certificateTemplateSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  version: { type: Number, default: 1 },
  parent: { type: mongoose.Schema.Types.ObjectId, ref: 'CertificateTemplate', default: null },
  status: { type: String, enum: STATUSES, default: 'draft' },
  source: {
    kind: { type: String, enum: ['pdf', 'image'], required: true },
    fileName: { type: String, default: '' },
    contentType: { type: String, default: '' },
    sha256: { type: String, required: true },
    size: { type: Number, default: 0 },
  },
  /** The canonical one-page PDF. Never selected unless asked for (`+pdf`). */
  pdf: { type: Buffer, required: true, select: false },
  page: {
    width: { type: Number, required: true },
    height: { type: Number, required: true },
  },
  detectedBy: { type: String, enum: ['text-layer', 'manual'], default: 'manual' },
  fields: { type: [fieldSchema], default: [] },
  createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  verifiedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  verifiedAt: { type: Date, default: null },
}, { timestamps: true });

certificateTemplateSchema.index({ status: 1, updatedAt: -1 });

const CertificateTemplate = mongoose.model('CertificateTemplate', certificateTemplateSchema);

module.exports = CertificateTemplate;
module.exports.STATUSES = STATUSES;
module.exports.FIELD_TYPES = FIELD_TYPES;
