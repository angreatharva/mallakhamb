/**
 * Draws certificates onto a template PDF (docs/participation-certificates-plan.md §6).
 *
 * pdf-lib + fontkit, pure JS (same on Windows, Render and the ARM VMs). The
 * template PDF is parsed once per call to `renderMany`, and each certificate is
 * a copy of its page with the fields drawn on top, so a 40-player ZIP parses
 * the template once.
 *
 * Coordinates are PDF points, origin bottom-left (what the editor stores).
 *   text   : baseline at rect.y + rect.h * BASELINE_RATIO, shrunk to fit rect.w
 *            down to minSize.
 *   strike : a line through the vertical middle of every option that does NOT
 *            apply (mode 'strike'); 'circle' rings and 'tick' marks the ones
 *            that DO apply.
 *
 * Fonts come from the @fontsource packages (OFL) and are always SUBSET:
 * embedding the whole WOFF made pdf-lib fall back to the wrong glyph widths.
 *
 * @module services/certificates/certificate-renderer
 */

const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb, degrees } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const { valueFor } = require('./certificate-bindings');

const BASELINE_RATIO = 0.28;

const FONT_FILES = Object.freeze({
  'poppins-400': ['@fontsource/poppins', 'poppins-latin-400-normal.woff'],
  'poppins-500': ['@fontsource/poppins', 'poppins-latin-500-normal.woff'],
  'poppins-600': ['@fontsource/poppins', 'poppins-latin-600-normal.woff'],
  'poppins-700': ['@fontsource/poppins', 'poppins-latin-700-normal.woff'],
  'noto-400': ['@fontsource/noto-sans', 'noto-sans-latin-400-normal.woff'],
  'noto-700': ['@fontsource/noto-sans', 'noto-sans-latin-700-normal.woff'],
});
const FONT_LABELS = Object.freeze({
  'poppins-400': 'Poppins Regular',
  'poppins-500': 'Poppins Medium',
  'poppins-600': 'Poppins SemiBold',
  'poppins-700': 'Poppins Bold',
  'noto-400': 'Noto Sans Regular',
  'noto-700': 'Noto Sans Bold',
});
const DEFAULT_FONT = 'poppins-600';

const fontBytesCache = new Map();
function fontBytes(key) {
  const k = FONT_FILES[key] ? key : DEFAULT_FONT;
  if (!fontBytesCache.has(k)) {
    const [pkg, file] = FONT_FILES[k];
    const dir = path.dirname(require.resolve(`${pkg}/package.json`));
    fontBytesCache.set(k, fs.readFileSync(path.join(dir, 'files', file)));
  }
  return fontBytesCache.get(k);
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  const n = m ? parseInt(m[1], 16) : 0x2e2a7a;
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/** Keep only characters the Latin subset can draw; anything else becomes '?'-free space. */
function drawable(font, text) {
  const chars = [...String(text || '')];
  const set = new Set(font.getCharacterSet ? font.getCharacterSet() : []);
  if (!set.size) return chars.join('');
  return chars.map((ch) => (set.has(ch.codePointAt(0)) ? ch : ' ')).join('').replace(/\s+/g, ' ').trim();
}

function fitSize(font, text, field) {
  const max = Number(field.size) || 28;
  const min = Math.min(Number(field.minSize) || 10, max);
  const width = field.rect.w;
  let size = max;
  while (size > min && font.widthOfTextAtSize(text, size) > width) size -= 0.5;
  return { size, overflow: font.widthOfTextAtSize(text, size) > width };
}

function drawText(page, font, field, text) {
  if (!field.rect || !text) return { overflow: false };
  const clean = drawable(font, text);
  const { size, overflow } = fitSize(font, clean, field);
  const w = font.widthOfTextAtSize(clean, size);
  let x = field.rect.x;
  if (field.align === 'center') x = field.rect.x + (field.rect.w - w) / 2;
  if (field.align === 'right') x = field.rect.x + field.rect.w - w;
  const y = field.rect.y + field.rect.h * BASELINE_RATIO;
  page.drawText(clean, { x, y, size, font, color: hexToRgb(field.color) });
  return { overflow, size };
}

function drawChoice(page, field, applies) {
  const options = field.options || [];
  const color = hexToRgb(field.color);
  const thickness = Number(field.thickness) || 2;
  const matched = options.filter((o) => applies.includes(o.value));
  const mode = field.mode || 'strike';

  if (mode === 'strike') {
    const strike = matched.length ? options.filter((o) => !applies.includes(o.value))
      : (field.whenNoMatch === 'leave' ? [] : options);
    for (const o of strike) {
      const y = o.rect.y + o.rect.h / 2;
      page.drawLine({ start: { x: o.rect.x - 2, y }, end: { x: o.rect.x + o.rect.w + 2, y }, thickness, color });
    }
    return;
  }
  for (const o of matched) {
    const { x, y, w, h } = o.rect;
    if (mode === 'circle') {
      page.drawEllipse({ x: x + w / 2, y: y + h / 2, xScale: w / 2 + 6, yScale: h / 2 + 4, borderColor: color, borderWidth: thickness });
    } else {
      // A tick just left of the option.
      const s = h * 0.8;
      const ox = x - s - 4;
      const oy = y + h * 0.15;
      page.drawLine({ start: { x: ox, y: oy + s * 0.45 }, end: { x: ox + s * 0.35, y: oy }, thickness, color });
      page.drawLine({ start: { x: ox + s * 0.35, y: oy }, end: { x: ox + s, y: oy + s }, thickness, color });
    }
  }
}

/**
 * Render one or more certificates from one template.
 *
 * @param {Object} template - { pdf: Buffer, fields: [] }
 * @param {Array<{snapshot, issue?}>} items
 * @param {Object} meet - the Competition (name, place, startDate, endDate)
 * @param {Object} [options]
 * @param {boolean} [options.single=false] - one PDF holding every page
 * @param {boolean} [options.outline=false] - draw field boxes (editor preview)
 * @returns {Promise<Array<{bytes: Uint8Array, warnings: string[]}>>|Promise<{bytes, warnings}>}
 */
async function render(template, items, meet, { single = false, outline = false } = {}) {
  const source = await PDFDocument.load(template.pdf, { ignoreEncryption: true });
  const outputs = [];
  const combined = single ? await PDFDocument.create() : null;
  if (combined) combined.registerFontkit(fontkit);

  for (const item of items) {
    const doc = combined || await PDFDocument.create();
    if (!combined) doc.registerFontkit(fontkit);
    const [page] = await doc.copyPages(source, [0]);
    doc.addPage(page);
    const fonts = {};
    const fontFor = async (key) => {
      const k = FONT_FILES[key] ? key : DEFAULT_FONT;
      if (!fonts[k]) fonts[k] = await doc.embedFont(fontBytes(k), { subset: true });
      return fonts[k];
    };
    const warnings = [];
    const ctx = { snapshot: item.snapshot, meet, issue: item.issue };

    for (const field of template.fields || []) {
      if (field.type === 'text') {
        const text = valueFor(field, ctx);
        // eslint-disable-next-line no-await-in-loop
        const font = await fontFor(field.font);
        const { overflow } = drawText(page, font, field, text);
        if (overflow) warnings.push(`"${text}" is too long for ${field.label || field.key}`);
      } else if (field.type === 'choice') {
        drawChoice(page, field, valueFor(field, ctx));
      }
      if (outline) outlineField(page, field);
    }

    const title = `Participation Certificate - ${item.snapshot?.fullName || ''}`.trim();
    if (!combined) {
      doc.setTitle(title);
      doc.setProducer('Mallakhamb Competition');
      doc.setCreator('Mallakhamb Competition');
      outputs.push({ bytes: await doc.save(), warnings });
    } else {
      outputs.push({ warnings });
    }
  }

  if (combined) {
    combined.setTitle('Participation Certificates');
    combined.setProducer('Mallakhamb Competition');
    return { bytes: await combined.save(), warnings: outputs.flatMap((o) => o.warnings) };
  }
  return outputs;
}

function outlineField(page, field) {
  const color = rgb(0.9, 0.1, 0.4);
  const boxes = field.type === 'text' ? [field.rect] : (field.options || []).map((o) => o.rect);
  for (const r of boxes.filter(Boolean)) {
    page.drawRectangle({ x: r.x, y: r.y, width: r.w, height: r.h, borderColor: color, borderWidth: 1, opacity: 0, borderOpacity: 0.8, rotate: degrees(0) });
  }
}

/** Render ONE certificate → bytes. */
async function renderOne(template, item, meet) {
  const [out] = await render(template, [item], meet);
  return out;
}

module.exports = {
  render,
  renderOne,
  FONT_FILES,
  FONT_LABELS,
  DEFAULT_FONT,
  BASELINE_RATIO,
};
