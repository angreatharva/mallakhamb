/**
 * Walk-in Excel: the template the desk hands out, and the reader for a filled one.
 *
 * Two shapes are read:
 *  - MKXL2 (the current template, or any sheet with the same headings, or a
 *    CSV): ONE flat sheet, one player per row, team and coach on every row,
 *    any number of teams (docs/walk-in-excel-bulk-import/PLAN.md §4). It
 *    carries the coach's passwords (owner decision O1, 2026-12-16) — they are
 *    returned to the service only, never stored or echoed (§6).
 *  - MKXL1 (desk v2): a Coach sheet and a Players sheet, one coach, no passwords.
 *
 * Reading never creates anything. The rows then go through the same checks
 * as any other desk row (walk-in.service#_check).
 *
 * @module services/walk-in/excel.service
 */

const { Readable } = require('stream');
const ExcelJS = require('exceljs');
const { ValidationError } = require('../../errors');
const { APPARATUS, ageGroupLabel } = require('../../config/cop-rules');
const L = require('../../utils/walk-in/excel-layout.util');

const VERSION_CELL = 'Z1';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A cell's value as plain text (or a Date) — formulas give their result, rich text its words. */
function cellText(cell) {
  let v = cell?.value;
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) v = v.result;
    else if (Array.isArray(v.richText)) v = v.richText.map((r) => r.text).join('');
    else if ('text' in v) v = v.text;
    else if ('hyperlink' in v) v = v.hyperlink;
    else v = '';
  }
  if (v instanceof Date) return v;
  return v === null || v === undefined ? '' : String(v).trim();
}

const pad = (n) => String(n).padStart(2, '0');

/** A date cell, or "DD-MM-YYYY" / "DD/MM/YYYY" / "YYYY-MM-DD" text → "YYYY-MM-DD", or null. */
function isoDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    // Excel stores a date as midnight UTC of that day.
    return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
  }
  const text = String(value || '').trim();
  let m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  let y; let mo; let d;
  if (m) [, d, mo, y] = m.map(Number);
  else if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text))) [, y, mo, d] = m.map(Number);
  else return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

const YES = new Set(['yes', 'y', '1', 'true', 'x']);
const NO = new Set(['', 'no', 'n', '0', 'false', '-']);

function genderOf(text) {
  const t = String(text || '').trim().toLowerCase();
  if (['male', 'm', 'boy', 'boys'].includes(t)) return 'Male';
  if (['female', 'f', 'girl', 'girls'].includes(t)) return 'Female';
  return null;
}

const tidy = (v) => String(v || '').toUpperCase().replace(/\s+/g, ' ').trim();
/** Team names compared without case or spaces. */
const sameText = (v) => tidy(v).replace(/\s+/g, '');

/** "Pole, Rope" / "pole + hanging" → apparatus names, plus the words it could not read. */
function apparatusFromText(text) {
  const found = [];
  const unknown = [];
  String(text || '').split(/[,;/+&\n]|\band\b/i).map((t) => t.trim().toLowerCase()).filter(Boolean).forEach((t) => {
    const a = APPARATUS.find((name) => t.startsWith(name.slice(0, 4).toLowerCase()));
    if (a) { if (!found.includes(a)) found.push(a); } else unknown.push(t);
  });
  return { found, unknown };
}

/** "08/09/2002" stored by Excel as a real date, shown month-first: the day may have been read as the month. */
function dateCheckOf(cell, iso) {
  const fmt = String(cell?.numFmt || '').toLowerCase().replace(/"[^"]*"|\[[^\]]*\]/g, '');
  const m = fmt.indexOf('m');
  const d = fmt.indexOf('d');
  if (m < 0 || d < 0 || m > d || !iso) return null;
  const [y, mo, day] = iso.split('-');
  if (Number(day) > 12 || day === mo) return null;
  return { swapped: `${y}-${day}-${mo}` };
}

class WalkInExcelService {
  /** The blank template (MKXL2), as an .xlsx buffer. */
  async template() {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Mallakhamb India walk-in desk';
    wb.created = new Date();

    const sheet = wb.addWorksheet(L.SHEETS.players, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = L.FLAT_COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.width }));
    sheet.getRow(1).font = { bold: true };
    sheet.getCell(VERSION_CELL).value = L.FLAT_VERSION;
    sheet.getColumn('Z').hidden = true;
    const groupList = `"${L.AGE_GROUP_CHOICES.map((g) => ageGroupLabel(g)).join(',')}"`;
    for (let r = 2; r <= L.TEMPLATE_ROWS + 1; r += 1) {
      L.FLAT_COLUMNS.forEach((c, i) => {
        const cell = sheet.getRow(r).getCell(i + 1);
        // Text, so Excel cannot turn 08/09/2002 into a date in the wrong order.
        if (c.key === 'dateOfBirth' || c.key === 'coachPhone') cell.numFmt = '@';
        if (c.key === 'gender') cell.dataValidation = { type: 'list', allowBlank: true, formulae: ['"Male,Female"'] };
        if (c.key === 'ageGroup') cell.dataValidation = { type: 'list', allowBlank: true, formulae: [groupList] };
      });
    }

    const help = wb.addWorksheet(L.SHEETS.readMe);
    help.getColumn(1).width = 110;
    [
      'Mallakhamb walk-in registration - Excel template',
      '',
      'One player per row. Several teams may share the file: every row carries its team and coach.',
      'Rows with the same Coach Email are one team. Use the same Team Name, phone and passwords on all of them.',
      'Names in English letters (A-Z). Player Name: first name, then surname ("Atharva Angre").',
      'Date of Birth as DD/MM/YYYY (for example 08/09/2002), with the year in full.',
      'Gender: Male or Female. Apparatus: Pole, Rope, Hanging - several separated by commas.',
      'Age Group may be left empty - the desk picks the youngest group the player fits.',
      'Age is counted on 31 December of the competition year (COP 1.8.3.2). A player may play up, never down.',
      'Coach Password and Player Password are needed only for a coach who has no account yet:',
      '  8 or more characters, with an upper-case letter, a lower-case letter and a number.',
      "  An existing coach's passwords are never changed by this file.",
      'THIS FILE CONTAINS PASSWORDS. Send it only to the competition office and delete it after the import.',
      "Players get no email: each gets a Player ID and starts with the coach's Player Password.",
      `At most ${L.MAX_ROWS} players and ${L.MAX_TEAMS} teams per file.`,
    ].forEach((line, i) => {
      help.getCell(`A${i + 1}`).value = line;
    });
    help.getCell('A1').font = { bold: true, size: 14 };

    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  /** The upload as a workbook (an .xlsx, or a CSV turned into one sheet). @private */
  async _load(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new ValidationError('Choose the filled Excel file');
    if (buffer.length > L.MAX_BYTES) throw new ValidationError('The Excel file is larger than 1 MB');
    const wb = new ExcelJS.Workbook();
    // .xlsx is a zip ("PK"). Anything else may be a CSV — but never binary (an old .xls, a protected workbook).
    if (buffer[0] === 0x50 && buffer[1] === 0x4b) {
      try {
        await wb.xlsx.load(buffer);
      } catch {
        throw new ValidationError('Could not open this Excel file. Save it as .xlsx and try again.');
      }
      return { wb, format: 'xlsx' };
    }
    if (buffer.includes(0)) {
      throw new ValidationError('This is not an .xlsx or .csv file. Save it as .xlsx, and do not protect it with a password.');
    }
    const text = buffer.toString('utf8').replace(/^﻿/, '');
    // Keep every value as typed: no guessing dates or numbers out of text.
    await wb.csv.read(Readable.from([text]), { map: (v) => v });
    return { wb, format: 'csv' };
  }

  /**
   * Read a filled file into teams.
   *
   * @param {Buffer} buffer
   * @returns {Promise<{format: string, rowCount: number, teams: Array<{
   *   key: string, teamName: string, coach: Object, rows: Array, problems: string[], notes: string[]
   * }>}>} `coach.password` / `coach.playerPassword` are secrets: the caller must never echo them.
   */
  async parseTeams(buffer) {
    const { wb, format } = await this._load(buffer);
    if (wb.getWorksheet(L.SHEETS.coach) && wb.getWorksheet(L.SHEETS.players)) {
      return { format: 'MKXL1', ...this._legacyTeams(await this._parseLegacy(wb)) };
    }
    return { format, ...this._parseFlat(wb) };
  }

  /** @private */
  _parseFlat(wb) {
    let found = null;
    for (const ws of wb.worksheets) {
      for (let r = 1; r <= Math.min(10, ws.rowCount) && !found; r += 1) {
        const cols = {};
        const appCols = [];
        ws.getRow(r).eachCell({ includeEmpty: false }, (cell, c) => {
          const key = L.headerKey(cellText(cell));
          const col = L.FLAT_COLUMNS.find((x) => x.aliases.includes(key));
          if (col && !cols[col.key]) cols[col.key] = c;
          const a = APPARATUS.find((name) => key === name.replace(/ Mallakhamb$/, '').toLowerCase());
          if (a) appCols.push({ c, apparatus: a });
        });
        if (cols.playerName && cols.dateOfBirth) found = { ws, headerRow: r, cols, appCols };
      }
      if (found) break;
    }
    const required = L.FLAT_COLUMNS.filter((c) => c.required).map((c) => c.header);
    if (!found) {
      throw new ValidationError(`Could not find the column headings. The sheet needs: ${required.join(', ')}.`);
    }
    const { ws, headerRow, cols, appCols } = found;
    const missing = L.FLAT_COLUMNS
      .filter((c) => c.required && !cols[c.key] && !(c.key === 'apparatus' && appCols.length))
      .map((c) => c.header);
    if (missing.length) throw new ValidationError(`These columns are missing: ${missing.join(', ')}. Use the Excel template from the desk.`);

    const teams = new Map();
    let rowCount = 0;
    let prev = null;
    const COACH_KEYS = ['teamName', 'coachName', 'coachEmail', 'coachPhone'];
    for (let r = headerRow + 1; r <= ws.rowCount; r += 1) {
      const row = ws.getRow(r);
      const raw = {};
      for (const [key, c] of Object.entries(cols)) raw[key] = cellText(row.getCell(c));
      const apps = appCols.map(({ c, apparatus }) => ({ apparatus, v: String(cellText(row.getCell(c)) || '').trim().toLowerCase() }));
      const { number, ...data } = raw;
      if (Object.values(data).every((v) => v === '') && apps.every((a) => a.v === '')) continue;
      // Team and coach written once, on the team's first row: carry them down.
      if (prev && COACH_KEYS.every((k) => !raw[k])) {
        for (const k of [...COACH_KEYS, 'coachPassword', 'playerPassword']) if (!raw[k]) raw[k] = prev[k];
      }
      prev = raw;
      rowCount += 1;
      if (rowCount > L.MAX_ROWS) throw new ValidationError(`At most ${L.MAX_ROWS} players per file. Split it into two.`);

      const issues = [];
      const issue = (field, message) => issues.push({ field, message });

      const words = tidy(raw.playerName).split(' ').filter(Boolean);
      if (!words.length) issue('firstName', 'Player Name is empty');
      else if (words.length === 1) issue('lastName', 'Write the first name and the surname');

      const dobCell = row.getCell(cols.dateOfBirth);
      const dob = isoDate(raw.dateOfBirth);
      const dobText = raw.dateOfBirth instanceof Date ? '' : String(raw.dateOfBirth || '');
      if (raw.dateOfBirth === '') issue('dateOfBirth', 'Date of Birth is empty');
      else if (!dob && /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2}$/.test(dobText)) issue('dateOfBirth', `"${dobText}": write the year in full (DD/MM/YYYY)`);
      else if (!dob) issue('dateOfBirth', `Could not read "${dobText}" as a date (use DD/MM/YYYY)`);

      const gender = genderOf(raw.gender);
      if (!gender) issue('gender', raw.gender ? `"${raw.gender}" is not Male or Female` : 'Gender is empty');

      let apparatus = [];
      if (cols.apparatus) {
        const { found: list, unknown } = apparatusFromText(raw.apparatus);
        apparatus = list;
        if (unknown.length) issue('apparatus', `Apparatus "${unknown.join(', ')}" - write Pole, Rope or Hanging`);
      }
      for (const a of apps) {
        if (YES.has(a.v) && !apparatus.includes(a.apparatus)) apparatus.push(a.apparatus);
        else if (!NO.has(a.v) && !YES.has(a.v)) issue('apparatus', `${a.apparatus.replace(/ Mallakhamb$/, '')}: "${a.v}" - write Yes or No`);
      }
      if (!apparatus.length && !issues.some((i) => i.field === 'apparatus')) issue('apparatus', 'Apparatus is empty');

      const email = String(raw.coachEmail || '').trim().toLowerCase();
      const key = email || `row-${r}`;
      if (!teams.has(key)) {
        teams.set(key, { key, firstRow: r, values: { teamName: [], coachName: [], coachPhone: [], coachPassword: [], playerPassword: [] }, rows: [] });
      }
      const team = teams.get(key);
      for (const k of Object.keys(team.values)) {
        const v = String(raw[k] ?? '').trim();
        if (v && !team.values[k].includes(v)) team.values[k].push(v);
      }
      team.email = email;
      team.rows.push({
        excelRow: r,
        number: number === '' || number instanceof Date ? null : String(number),
        firstName: words[0] || '',
        lastName: words.slice(1).join(' '),
        dateOfBirth: dob || '',
        dobRaw: dob ? '' : dobText,
        dateCheck: raw.dateOfBirth instanceof Date ? dateCheckOf(dobCell, dob) : null,
        gender,
        ageGroupText: raw.ageGroup instanceof Date ? '' : String(raw.ageGroup || '').trim(),
        apparatus,
        issues,
      });
    }

    if (teams.size > L.MAX_TEAMS) throw new ValidationError(`At most ${L.MAX_TEAMS} teams per file. Split it into two.`);

    const result = [...teams.values()].map((t) => {
      const problems = [];
      const notes = [];
      const v = t.values;
      const distinct = (list, norm) => [...new Map(list.map((x) => [norm(x), x])).values()];
      const teamNames = distinct(v.teamName, sameText);
      const coachNames = distinct(v.coachName, sameText);
      const phones = distinct(v.coachPhone, (x) => x.replace(/\D/g, ''));
      const coachName = coachNames[0] || '';
      if (!t.email) problems.push('Coach Email is empty');
      else if (!EMAIL.test(t.email)) problems.push(`Coach Email "${t.email}" is not a valid email address`);
      if (!teamNames.length) problems.push('Team Name is empty');
      if (teamNames.length > 1) problems.push(`${coachName || t.email} is listed with ${teamNames.join(' and ')}. A coach has one team: use one Team Name.`);
      if (phones.length > 1) problems.push('Coach Phone is different on some rows of this team');
      if (v.coachPassword.length > 1) problems.push('Coach Password is different on some rows of this team');
      if (v.playerPassword.length > 1) problems.push('Player Password is different on some rows of this team');
      if (coachNames.length > 1) notes.push(`Coach Name is written in different ways (${coachNames.join(' / ')}); "${coachName}" is used.`);
      const nameWords = tidy(coachName).split(' ').filter(Boolean);
      return {
        key: t.key,
        firstRow: t.firstRow,
        teamName: String(teamNames[0] || '').replace(/\s+/g, ' ').trim(),
        coach: {
          name: coachName,
          firstName: nameWords[0] ? nameWords[0][0] + nameWords[0].slice(1).toLowerCase() : '',
          lastName: nameWords.slice(1).map((w) => w[0] + w.slice(1).toLowerCase()).join(' '),
          email: t.email,
          phone: phones[0] || '',
          password: v.coachPassword[0] || '',
          playerPassword: v.playerPassword[0] || '',
        },
        rows: t.rows,
        problems,
        notes,
      };
    });
    // The same team name under two emails is two coaches' teams — allowed, but said.
    for (const t of result) {
      const twins = result.filter((o) => o !== t && t.teamName && sameText(o.teamName) === sameText(t.teamName));
      if (twins.length) t.notes.push(`Another team in this file is also called ${t.teamName} (coach ${twins.map((o) => o.coach.email || o.coach.name).join(', ')}): they are separate teams.`);
    }
    return { rowCount, teams: result };
  }

  /** MKXL1's single coach as one team. @private */
  _legacyTeams(parsed) {
    const byRow = new Map();
    for (const e of parsed.errors) if (e.excelRow) byRow.set(e.excelRow, [...(byRow.get(e.excelRow) || []), { field: e.field, message: e.message }]);
    const problems = [];
    if (!parsed.coach.email) problems.push('Coach email is empty on the Coach sheet');
    else if (!EMAIL.test(parsed.coach.email)) problems.push(`Coach email "${parsed.coach.email}" is not a valid email address`);
    return {
      rowCount: parsed.rows.length,
      teams: parsed.rows.length ? [{
        key: parsed.coach.email || 'coach-sheet',
        firstRow: 2,
        teamName: parsed.coach.teamName,
        coach: {
          name: [parsed.coach.firstName, parsed.coach.lastName].filter(Boolean).join(' '),
          firstName: parsed.coach.firstName,
          lastName: parsed.coach.lastName,
          email: parsed.coach.email,
          phone: parsed.coach.phone,
          password: '',
          playerPassword: '',
        },
        rows: parsed.rows.map((r) => ({
          excelRow: r.excelRow,
          number: null,
          firstName: r.firstName,
          lastName: r.lastName,
          dateOfBirth: r.dateOfBirth,
          dobRaw: r.dobRaw,
          dateCheck: null,
          gender: r.gender,
          ageGroupText: r.ageGroup || '',
          apparatus: r.apparatus,
          issues: byRow.get(r.excelRow) || [],
        })),
        problems,
        notes: [],
      }] : [],
    };
  }

  /**
   * One coach's details and rows — the desk v2 shape ("Fill from Excel").
   * A flat sheet answers with its FIRST team.
   *
   * @param {Buffer} buffer
   * @returns {Promise<{coach: Object, rows: Array, errors: Array}>}
   */
  async parse(buffer) {
    const { wb } = await this._load(buffer);
    if (wb.getWorksheet(L.SHEETS.coach) && wb.getWorksheet(L.SHEETS.players)) return this._parseLegacy(wb);
    const { teams } = this._parseFlat(wb);
    const t = teams[0];
    if (!t) return { coach: {}, rows: [], errors: [{ excelRow: null, field: null, message: 'The sheet has no players' }] };
    return {
      coach: { firstName: t.coach.firstName, lastName: t.coach.lastName, email: t.coach.email, phone: t.coach.phone, teamName: t.teamName },
      rows: t.rows.map(({ issues, ageGroupText, dateCheck, number, ...r }) => ({ ...r, ageGroup: L.ageGroupFromLabel(ageGroupText) || null })),
      errors: t.rows.flatMap((r) => r.issues.map((i) => ({ excelRow: r.excelRow, ...i }))),
      teams: teams.length,
    };
  }

  /** MKXL1: the Coach sheet + the Players sheet. @private */
  async _parseLegacy(wb) {
    const coachSheet = wb.getWorksheet(L.SHEETS.coach);
    const sheet = wb.getWorksheet(L.SHEETS.players);
    if (cellText(sheet.getCell(VERSION_CELL)) !== L.TEMPLATE_VERSION) {
      throw new ValidationError('This is an older or different template. Download the current Excel template and copy the players onto it.');
    }
    const wrong = L.PLAYER_COLUMNS.find((c, i) => cellText(sheet.getRow(1).getCell(i + 1)) !== c.header);
    if (wrong) throw new ValidationError(`The Players sheet's columns were changed ("${wrong.header}" is missing). Use the template as it is.`);

    const coach = {};
    L.COACH_FIELDS.forEach((f, i) => {
      const v = cellText(coachSheet.getRow(i + 1).getCell(2));
      coach[f.key] = v instanceof Date ? '' : String(v || '').trim();
    });
    coach.email = coach.email.toLowerCase();

    const rows = [];
    const errors = [];
    for (let r = 2; r <= sheet.rowCount; r += 1) {
      const row = sheet.getRow(r);
      const raw = Object.fromEntries(L.PLAYER_COLUMNS.map((c, i) => [c.key, cellText(row.getCell(i + 1))]));
      if (Object.values(raw).every((v) => v === '')) continue;
      if (rows.length >= L.MAX_ROWS) throw new ValidationError(`At most ${L.MAX_ROWS} players per file. Split it into two.`);
      const err = (field, message) => errors.push({ excelRow: r, field, message });

      const dob = isoDate(raw.dateOfBirth);
      if (raw.dateOfBirth === '') err('dateOfBirth', 'Date of birth is empty');
      else if (!dob) err('dateOfBirth', `Could not read "${raw.dateOfBirth}" as a date (use DD-MM-YYYY)`);
      const gender = genderOf(raw.gender);
      if (!gender) err('gender', raw.gender ? `"${raw.gender}" is not Male or Female` : 'Gender is empty');
      const group = L.ageGroupFromLabel(raw.ageGroup);
      if (group === undefined) err('ageGroup', `"${raw.ageGroup}" is not an age group`);
      const apparatus = [];
      for (const c of L.PLAYER_COLUMNS.filter((x) => x.apparatus)) {
        const v = String(raw[c.key] || '').trim().toLowerCase();
        if (YES.has(v)) apparatus.push(c.apparatus);
        else if (!NO.has(v)) err('apparatus', `${c.header}: "${raw[c.key]}" - write Yes or No`);
      }
      if (!tidy(raw.firstName)) err('firstName', 'First name is empty');
      if (!tidy(raw.lastName)) err('lastName', 'Last name is empty');

      rows.push({
        excelRow: r,
        firstName: tidy(raw.firstName),
        lastName: tidy(raw.lastName),
        dateOfBirth: dob || '',
        dobRaw: dob || raw.dateOfBirth instanceof Date ? '' : String(raw.dateOfBirth || ''),
        gender,
        ageGroup: group || null,
        apparatus: apparatus.filter((a) => APPARATUS.includes(a)),
      });
    }
    if (rows.length === 0) errors.push({ excelRow: null, field: null, message: 'The Players sheet has no players' });
    return { coach, rows, errors };
  }

  /**
   * The import report: every row of the file with what happened to it.
   * Built from the preview, so it can never carry a password.
   *
   * @param {{teams: Array}} preview - walk-in.service#previewExcel
   * @returns {Promise<Buffer>}
   */
  async report(preview) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Import report', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: '#', width: 6 }, { header: 'Excel row', width: 10 }, { header: 'Team', width: 22 },
      { header: 'Coach Email', width: 30 }, { header: 'Player', width: 28 }, { header: 'Date of Birth', width: 14 },
      { header: 'Gender', width: 10 }, { header: 'Age Group', width: 14 }, { header: 'Apparatus', width: 22 },
      { header: 'Status', width: 22 }, { header: 'Player ID', width: 30 }, { header: 'Problem / note', width: 80 },
    ];
    ws.getRow(1).font = { bold: true };
    const STATUS = {
      mapped: 'Already mapped', registered: 'Already registered', 'other-level': 'Registered at another level',
      new: 'New player', check: 'Check', critical: 'Not imported',
    };
    for (const team of preview.teams || []) {
      for (const r of team.rows) {
        const why = team.critical && r.status !== 'mapped' ? [team.critical] : [];
        ws.addRow([
          r.number ?? '', r.excelRow, team.teamName, team.key, `${r.firstName} ${r.lastName}`.trim(),
          r.dateOfBirth ? r.dateOfBirth.split('-').reverse().join('/') : r.dobRaw, r.gender || '',
          r.ageGroup ? ageGroupLabel(r.ageGroup, preview.customAgeGroups || []) : '', (r.apparatus || []).map((a) => a.replace(/ Mallakhamb$/, '')).join(', '),
          team.critical && r.status !== 'mapped' ? 'Not imported' : (STATUS[r.status] || r.status), r.player?.loginId || '',
          [...why, ...(r.issues || []).filter((i) => i.level !== 'info').map((i) => i.message), ...(r.notes || [])].join(' · '),
        ]);
      }
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}

module.exports = WalkInExcelService;
module.exports.isoDate = isoDate;
module.exports.apparatusFromText = apparatusFromText;
module.exports.VERSION_CELL = VERSION_CELL;
