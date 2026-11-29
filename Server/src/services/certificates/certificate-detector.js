/**
 * Proposes certificate fields from a template PDF's text layer
 * (docs/participation-certificates-plan.md §4). It only PROPOSES: the Super
 * Admin always checks the boxes and verifies sample certificates before a
 * template can be used.
 *
 * Rules (all case-insensitive):
 *   "Name" / "Player name" / "Participant" label → text field bound to
 *     player.fullName, from just right of the label to the right edge of the
 *     text block, sitting on the label's line.
 *   "Institution" / "School" / "Club" / "Team" / "Organisation" / "Academy"
 *     label → text field bound to team.name, same geometry.
 *   Gender words (Men's / Women's / Boys / Girls / Male / Female) on one line
 *     → one choice field (entry.gender, strike).
 *   Apparatus words (Pole / Rope / Hanging) on one line → one choice field
 *     (entry.apparatus, multi, strike).
 *
 * Words inside a longer text run get an x estimated from the run's width in
 * proportion to character count — close enough to draw a strike-through, and
 * the reason the verify step is mandatory.
 *
 * pdfjs-dist 3.x (CommonJS legacy build) is used for text only; no canvas.
 *
 * @module services/certificates/certificate-detector
 */

const { BINDINGS } = require('./certificate-bindings');

let pdfjs = null;
function loadPdfjs() {
  if (!pdfjs) {
    // The legacy build tries to polyfill these from `canvas` (not installed:
    // we never rasterise) and warns on every require. Text extraction does
    // not need them.
    if (typeof globalThis.DOMMatrix === 'undefined') globalThis.DOMMatrix = class DOMMatrix {};
    if (typeof globalThis.Path2D === 'undefined') globalThis.Path2D = class Path2D {};
    // eslint-disable-next-line global-require
    pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  }
  return pdfjs;
}

const NAME_LABEL = /^(participant'?s?\s+name|player'?s?\s+name|name\s+of\s+(the\s+)?(participant|player)|name|participant)\s*[:.]?$/i;
const TEAM_LABEL = /^(institution|institute|school|college|club|team|organi[sz]ation|academy|centre|center|mandal|vyayamshala)(\s+name)?\s*[:.]?$/i;

/** Text items → words with positions (PDF points, baseline y). */
function wordsOf(items) {
  const words = [];
  for (const it of items) {
    const str = String(it.str || '');
    if (!str.trim()) continue;
    const [, , , , e, f] = it.transform;
    const total = str.length || 1;
    const re = /\S+/g;
    let m;
    while ((m = re.exec(str))) {
      const x = e + (it.width * m.index) / total;
      const w = (it.width * m[0].length) / total;
      words.push({ text: m[0], x, y: f, w, h: it.height || Math.abs(it.transform[3]) || 12, run: it });
    }
  }
  return words;
}

/** Items → lines (same baseline within 2 pt), each with its text and box. */
function linesOf(items) {
  const lines = [];
  for (const it of items) {
    if (!String(it.str || '').trim()) continue;
    const [, , , , e, f] = it.transform;
    let line = lines.find((l) => Math.abs(l.y - f) < 2);
    if (!line) { line = { y: f, items: [] }; lines.push(line); }
    line.items.push({ str: it.str, x: e, w: it.width, h: it.height || 12 });
  }
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    l.x = l.items[0].x;
    l.right = Math.max(...l.items.map((i) => i.x + i.w));
    l.text = l.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
    l.h = Math.max(...l.items.map((i) => i.h));
  }
  return lines.sort((a, b) => b.y - a.y);
}

const norm = (t) => String(t || '').toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z']/g, '');

function textField(key, bind, label, line, labelItem, rightEdge, textCase = 'title') {
  const x = labelItem.x + labelItem.w + Math.max(8, labelItem.h * 0.4);
  const h = labelItem.h * 1.5;
  // Baseline a few points above the label's, so descenders clear the printed underline.
  const y = line.y - h * 0.28 + Math.max(6, labelItem.h * 0.25);
  return {
    key,
    type: 'text',
    bind,
    label,
    rect: { x: round(x), y: round(y), w: round(Math.max(40, rightEdge - x)), h: round(h) },
    font: 'poppins-600',
    size: round(labelItem.h),
    minSize: round(Math.max(8, labelItem.h * 0.55)),
    align: 'left',
    case: textCase,
    color: '#2E2A7A',
  };
}

function round(n) { return Math.round(n * 10) / 10; }

function choiceField(key, bind, words) {
  const b = BINDINGS[bind];
  const options = [];
  for (const v of b.values) {
    const word = words.find((w) => v.words.includes(norm(w.text)));
    if (word) {
      options.push({
        label: word.text.replace(/[^\w']/g, ''),
        value: v.value,
        rect: { x: round(word.x), y: round(word.y - word.h * 0.2), w: round(word.w), h: round(word.h) },
      });
    }
  }
  if (options.length < 2) return null;
  return {
    key,
    type: 'choice',
    bind,
    label: b.label,
    mode: 'strike',
    multi: !!b.multi,
    whenNoMatch: 'strike-all',
    thickness: round(Math.max(1.2, words[0].h * 0.08)),
    color: '#2E2A7A',
    options,
  };
}

/** Group matching words by line and return the first line holding ≥ 2 of them. */
function choiceWords(words, bind) {
  const all = new Set(BINDINGS[bind].values.flatMap((v) => v.words));
  const hits = words.filter((w) => all.has(norm(w.text)));
  const byLine = new Map();
  for (const w of hits) {
    const k = Math.round(w.y);
    const key = [...byLine.keys()].find((y) => Math.abs(y - k) < 2) ?? k;
    if (!byLine.has(key)) byLine.set(key, []);
    byLine.get(key).push(w);
  }
  const lines = [...byLine.values()].filter((l) => new Set(l.map((w) => norm(w.text))).size >= 2);
  lines.sort((a, b) => b[0].y - a[0].y);
  return lines[0] || null;
}

/**
 * @param {Buffer|Uint8Array} pdfBytes
 * @returns {Promise<{page:{width,height}, fields:Array, textFound:boolean}>}
 */
async function detect(pdfBytes) {
  const lib = loadPdfjs();
  const data = new Uint8Array(pdfBytes);
  const doc = await lib.getDocument({ data, disableFontFace: true, useSystemFonts: false, isEvalSupported: false, verbosity: 0 }).promise;
  try {
    const page = await doc.getPage(1);
    const [x0, y0, x1, y1] = page.view;
    const size = { width: x1 - x0, height: y1 - y0 };
    const content = await page.getTextContent();
    const items = content.items.filter((i) => typeof i.str === 'string');
    const lines = linesOf(items);
    const words = wordsOf(items);
    const fields = [];

    // Right edge of the text block that the label starts: the widest line
    // starting at the same x (±12 pt). Fallback: page width minus the left margin.
    const rightEdgeFor = (x) => {
      const same = lines.filter((l) => Math.abs(l.x - x) < 12);
      const r = same.length ? Math.max(...same.map((l) => l.right)) : 0;
      return r > x + 100 ? r : size.width - x;
    };

    // Team names keep their own letters ("DSOM-A", "SGAM Dadar"); title case
    // would turn acronyms into "Dsom-A". Player names are tidied to "Arya Patil".
    const labelled = [
      ['name', 'player.fullName', 'Player name', NAME_LABEL, 'title'],
      ['institution', 'team.name', 'Team / institution', TEAM_LABEL, 'as-is'],
    ];
    for (const [key, bind, label, re, textCase] of labelled) {
      const line = lines.find((l) => re.test(l.text) || re.test(l.items[0].str.trim()));
      if (!line) continue;
      const item = line.items[0];
      fields.push(textField(key, bind, label, line, item, rightEdgeFor(item.x), textCase));
    }

    const gender = choiceWords(words, 'entry.gender');
    if (gender) { const f = choiceField('gender', 'entry.gender', gender); if (f) fields.push(f); }
    const apparatus = choiceWords(words, 'entry.apparatus');
    if (apparatus) { const f = choiceField('apparatus', 'entry.apparatus', apparatus); if (f) fields.push(f); }

    return { page: size, fields, textFound: items.length > 0 };
  } finally {
    await doc.destroy();
  }
}

/** Page size only (for image-wrapped or text-less PDFs). */
async function pageSize(pdfBytes) {
  const lib = loadPdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(pdfBytes), verbosity: 0, isEvalSupported: false }).promise;
  try {
    const page = await doc.getPage(1);
    const [x0, y0, x1, y1] = page.view;
    return { width: x1 - x0, height: y1 - y0, pages: doc.numPages };
  } finally {
    await doc.destroy();
  }
}

module.exports = { detect, pageSize, NAME_LABEL, TEAM_LABEL, _internals: { wordsOf, linesOf, choiceWords } };
