/**
 * Participation certificates — the pure parts (docs/participation-certificates-plan.md §3, §4, §6):
 * the bind catalogue, field detection on the real template, rendering, and the
 * template field rules.
 */
const fs = require('fs');
const path = require('path');
const { PDFDocument } = require('pdf-lib');
const bindings = require('../../../../src/services/certificates/certificate-bindings');
const { detect } = require('../../../../src/services/certificates/certificate-detector');
const { render } = require('../../../../src/services/certificates/certificate-renderer');
const { cleanFields, canonicalPdf, sniff } = require('../../../../src/services/certificates/certificate-template.service');
const { suggestCode, canonicalApparatus, fileNameFor, contentDisposition } = require('../../../../src/services/certificates/certificate.service');

const FIXTURE = path.join(__dirname, '../../../fixtures/certificates/encouragement-en-a4.pdf');
const template = () => fs.readFileSync(FIXTURE);

// pdfjs (text layer) on a ~600 KB PDF: give it room on a slow CI box.
jest.setTimeout(60000);

describe('bind catalogue', () => {
  test('date ranges read like the printed certificates', () => {
    expect(bindings.dateRange('2026-12-12', '2026-12-13')).toBe('12th & 13th December 2026');
    expect(bindings.dateRange('2026-12-01', '2026-12-01')).toBe('1st December 2026');
    expect(bindings.dateRange('2026-11-30', '2026-12-02')).toBe('30th November – 2nd December 2026');
    expect(bindings.dateRange('2026-12-21', '2026-12-23')).toBe('21st – 23rd December 2026');
  });

  test('title case keeps apostrophes and hyphens; as-is keeps acronyms', () => {
    expect(bindings.applyCase('ARYA  vikas PATIL', 'title')).toBe('Arya Vikas Patil');
    expect(bindings.applyCase("d'souza patil-kale", 'title')).toBe("D'Souza Patil-Kale");
    expect(bindings.applyCase('DSOM-A', 'as-is')).toBe('DSOM-A');
    expect(bindings.applyCase('arya patil', 'upper')).toBe('ARYA PATIL');
  });

  test('choice binds read the ENTRY values from the snapshot', () => {
    const snapshot = { gender: 'Female', apparatus: ['Rope Mallakhamb'] };
    expect(bindings.valueFor({ type: 'choice', bind: 'entry.gender' }, { snapshot })).toEqual(['Female']);
    expect(bindings.valueFor({ type: 'choice', bind: 'entry.apparatus' }, { snapshot })).toEqual(['Rope Mallakhamb']);
    expect(bindings.valueFor({ type: 'text', bind: 'nope' }, { snapshot })).toBe('');
  });

  test('the catalogue has no functions in it (it goes to the browser)', () => {
    expect(JSON.parse(JSON.stringify(bindings.catalogue()))).toEqual(bindings.catalogue());
  });
});

describe('field detection on the Late Bhausaheb Ranade template', () => {
  let result;
  beforeAll(async () => { result = await detect(template()); });

  test('finds the four fields with the right binds', () => {
    expect(result.page).toEqual({ width: 1241, height: 1754 });
    expect(result.fields.map((f) => [f.key, f.bind])).toEqual([
      ['name', 'player.fullName'],
      ['institution', 'team.name'],
      ['gender', 'entry.gender'],
      ['apparatus', 'entry.apparatus'],
    ]);
  });

  test('the Name line starts right of the label and runs to the text block edge', () => {
    const name = result.fields.find((f) => f.key === 'name');
    expect(name.rect.x).toBeGreaterThan(128 + 93);
    expect(name.rect.x + name.rect.w).toBeCloseTo(1105, 0);
    expect(name.case).toBe('title');
    expect(result.fields.find((f) => f.key === 'institution').case).toBe('as-is');
  });

  test("Men's / Women's and Pole / Rope map to the entry values", () => {
    const gender = result.fields.find((f) => f.key === 'gender');
    expect(gender.options.map((o) => [o.label, o.value])).toEqual([["Men's", 'Male'], ["Women's", 'Female']]);
    const apparatus = result.fields.find((f) => f.key === 'apparatus');
    expect(apparatus.multi).toBe(true);
    expect(apparatus.options.map((o) => o.value)).toEqual(['Pole Mallakhamb', 'Rope Mallakhamb']);
    // On the paragraph's first line (baseline 618), word boxes in reading order.
    expect(apparatus.options[0].rect.x).toBeCloseTo(933.4, 0);
    expect(apparatus.options[1].rect.x).toBeCloseTo(1037.9, 0);
  });
});

describe('rendering', () => {
  let fields;
  beforeAll(async () => { fields = (await detect(template())).fields; });
  const meet = { name: 'Late Bhausaheb Ranade', startDate: new Date('2026-12-12'), endDate: new Date('2026-12-13') };

  test('one PDF per certificate, each a single page with its title set', async () => {
    const outs = await render({ pdf: template(), fields }, [
      { snapshot: { fullName: 'Arya Patil', teamName: 'DSOM-A', gender: 'Male', apparatus: ['Pole Mallakhamb'] } },
      { snapshot: { fullName: 'Sanvi Deshpande', teamName: 'SGAM', gender: 'Female', apparatus: ['Rope Mallakhamb', 'Pole Mallakhamb'] } },
    ], meet);
    expect(outs).toHaveLength(2);
    for (const o of outs) {
      const doc = await PDFDocument.load(o.bytes);
      expect(doc.getPageCount()).toBe(1);
      expect(doc.getTitle()).toMatch(/^Participation Certificate - /);
      expect(o.warnings).toEqual([]);
    }
  });

  test('the name is written into the PDF text', async () => {
    const [out] = await render({ pdf: template(), fields }, [{ snapshot: { fullName: 'Arya Patil', teamName: 'DSOM-A', gender: 'Male', apparatus: [] } }], meet);
    // eslint-disable-next-line global-require
    const lib = require('pdfjs-dist/legacy/build/pdf.js');
    const doc = await lib.getDocument({ data: new Uint8Array(out.bytes), verbosity: 0 }).promise;
    const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => i.str);
    expect(text).toEqual(expect.arrayContaining(['Arya Patil', 'DSOM-A']));
    await doc.destroy();
  });

  test('a name too long even at the smallest size is reported, not cut silently', async () => {
    const narrow = fields.map((f) => (f.key === 'name' ? { ...f, rect: { ...f.rect, w: 60 }, minSize: 20 } : f));
    const [out] = await render({ pdf: template(), fields: narrow }, [{ snapshot: { fullName: 'Shriyash Ramchandra Deshmukh', gender: 'Male', apparatus: [] } }], meet);
    expect(out.warnings[0]).toMatch(/too long/);
  });

  test('a single combined PDF holds every sample page', async () => {
    const out = await render({ pdf: template(), fields }, [{ snapshot: { fullName: 'A' } }, { snapshot: { fullName: 'B' } }, { snapshot: { fullName: 'C' } }], meet, { single: true });
    expect((await PDFDocument.load(out.bytes)).getPageCount()).toBe(3);
  });
});

describe('template rules', () => {
  const page = { width: 600, height: 800 };
  const text = { bind: 'player.fullName', rect: { x: 10, y: 10, w: 200, h: 20 } };

  test('unknown binds, boxes off the page and wrong option values are refused', () => {
    expect(() => cleanFields([{ ...text, bind: 'player.password' }], page)).toThrow(/unknown value/);
    expect(() => cleanFields([{ ...text, rect: { x: 500, y: 10, w: 200, h: 20 } }], page)).toThrow(/outside the page/);
    expect(() => cleanFields([{ bind: 'entry.gender', options: [{ value: 'Other', rect: { x: 1, y: 1, w: 5, h: 5 } }] }], page)).toThrow(/must be one of/);
  });

  test('the field type comes from the bind, and values are clamped', () => {
    const [f] = cleanFields([{ ...text, type: 'choice', size: 999, color: 'red', font: 'comic-sans' }], page);
    expect(f).toMatchObject({ type: 'text', size: 200, color: '#2E2A7A', font: 'poppins-600' });
  });

  test('uploads are sniffed by content, not by name; images become one A4-wide page', async () => {
    expect(sniff(Buffer.from('%PDF-1.7'))).toBe('application/pdf');
    expect(sniff(Buffer.from('hello world'))).toBeNull();
    // 1×1 PNG
    const onePx = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const canon = await canonicalPdf(onePx);
    expect(canon.kind).toBe('image');
    const doc = await PDFDocument.load(canon.pdf);
    expect(Math.round(doc.getPage(0).getWidth())).toBe(595);
    await expect(canonicalPdf(Buffer.from('not a file at all'))).rejects.toThrow(/PDF, PNG or JPEG/);
  });
});

describe('small helpers', () => {
  test('public codes from the meet name', () => {
    expect(suggestCode('Bhausaheb Ranade Navodit', 2026)).toBe('brn26');
    expect(suggestCode('Late Bhausaheb Ranade Divisional Novice Mallakhamb Competition', 2026)).toBe('lbrdnmc26');
    expect(suggestCode('', 2027)).toBe('meet27');
  });

  test('apparatus names normalise', () => {
    expect(canonicalApparatus('pole')).toBe('Pole Mallakhamb');
    expect(canonicalApparatus('Hanging Mallakhamb')).toBe('Hanging Mallakhamb');
    expect(canonicalApparatus('trampoline')).toBeNull();
  });

  test('file names are safe and the header carries a UTF-8 fallback', () => {
    expect(fileNameFor({ snapshot: { fullName: 'A/B: "C"' } })).toBe('Certificate - A B C.pdf');
    expect(contentDisposition('attachment', 'Certificate - आर्या.pdf')).toMatch(/filename="Certificate - _+\.pdf"; filename\*=UTF-8''/);
  });
});
