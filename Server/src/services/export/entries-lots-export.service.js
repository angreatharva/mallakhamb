/**
 * Excel downloads of a meet (owner, 2026-12-06):
 *  - Entries: one row per PAID team — coach, phone, paid-player counts by
 *    gender × age group, amount and date paid. Super Admin.
 *  - Lots: a ZIP with one workbook per category (competition type / gender /
 *    age group), just "Team Lot | Team" sorted by lot. Admin and Super Admin.
 *
 * Lots are read through PerformanceOrderService#getOrderedRoster, the same
 * read the Lots page uses, so a file never disagrees with the screen.
 *
 * @module services/export/entries-lots-export.service
 */

const ExcelJS = require('exceljs');
const mongoose = require('mongoose');
const { NotFoundError } = require('../../errors');
const { ageGroupLabel, sortAgeGroups, customAgeGroupsOf, toCompetitionTypeSlug } = require('../../config/cop-rules');
const { categoryAgeGroups, runsAllAges, ALL_AGES } = require('../../utils/data/category.util');
const { contentDisposition } = require('../certificates/certificate.service');

const GENDERS = [['Male', 'Boys'], ['Female', 'Girls']];
const TYPE_LABEL = { competition_1: 'Competition I', competition_2: 'Competition II', competition_3: 'Competition III' };
const idOf = (v) => String(v?._id || v || '');

/** "Under 14" safe as a file or folder name. */
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled';

const ddmmyyyy = (d) => {
  if (!d) return '';
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return '';
  return `${String(x.getUTCDate()).padStart(2, '0')}-${String(x.getUTCMonth() + 1).padStart(2, '0')}-${x.getUTCFullYear()}`;
};

/** A registration counts as paid when it was submitted or its payment completed. */
const isPaid = (reg) => Boolean(reg?.isSubmitted || reg?.paymentStatus === 'completed');

/**
 * The squad players whose fee is paid. A submitted team has paid for everyone
 * in it; a reopened team (not submitted, payment completed) only for those
 * stamped in paidEntries — new players count once they pay. A reopened team
 * from before paidEntries existed has none stamped, so its squad counts.
 */
function paidPlayers(reg) {
  const players = (reg.players || []).filter((p) => p && p.player);
  if (reg.isSubmitted) return players;
  const paid = new Set((reg.paidEntries || []).map((e) => idOf(e.player)));
  return paid.size ? players.filter((p) => paid.has(idOf(p.player))) : players;
}

function amountPaid(reg) {
  const fromEntries = (reg.paidEntries || []).reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  return fromEntries > 0 ? fromEntries : (Number(reg.paymentAmount) || 0);
}

/**
 * The age-group columns per gender: the meet's own groups in age order, plus
 * any group a paid player is entered in that the meet no longer lists (so no
 * player is silently dropped from a count).
 */
function entryColumns(competition, regs) {
  const custom = customAgeGroupsOf(competition);
  return GENDERS.map(([gender, word]) => {
    const groups = new Set((competition.ageGroups || []).filter((g) => g.gender === gender).map((g) => g.ageGroup));
    for (const reg of regs) for (const p of paidPlayers(reg)) if (p.gender === gender && p.ageGroup) groups.add(p.ageGroup);
    return { gender, word, groups: sortAgeGroups([...groups], custom), labels: null };
  }).map((c) => ({ ...c, labels: c.groups.map((g) => ageGroupLabel(g, custom)) }));
}

/**
 * The Entries sheet as plain data: header labels, one row per paid team, and
 * a totals row. Pure — the unit tests call it with a hand-made meet.
 *
 * @param {Object} competition - lean, registeredTeams[].team/.coach populated
 * @returns {{header: string[], rows: Array<Array>, totals: Array}}
 */
function buildEntryRows(competition) {
  const regs = (competition.registeredTeams || []).filter((r) => r.isActive !== false && isPaid(r));
  const columns = entryColumns(competition, regs);
  const header = ['#', 'Team', 'Coach', 'Coach phone'];
  for (const c of columns) {
    c.labels.forEach((l) => header.push(`${c.word} ${l}`));
    header.push(`${c.word} total`);
  }
  header.push('Total players', 'Amount paid (₹)', 'Paid on');

  const rows = regs
    .map((reg) => {
      const players = paidPlayers(reg);
      const coach = reg.coach || {};
      const row = [0, reg.team?.name || '', [coach.firstName, coach.lastName].filter(Boolean).join(' '), coach.phone || ''];
      for (const c of columns) {
        const mine = players.filter((p) => p.gender === c.gender);
        c.groups.forEach((g) => row.push(mine.filter((p) => p.ageGroup === g).length));
        row.push(mine.length);
      }
      row.push(players.length, amountPaid(reg), ddmmyyyy(reg.paymentVerifiedAt || reg.submittedAt));
      return row;
    })
    .sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  rows.forEach((r, i) => { r[0] = i + 1; });

  const totals = header.map((_, i) => {
    if (i === 1) return 'TOTAL';
    if (i < 4 || i === header.length - 1) return '';
    return rows.reduce((s, r) => s + (Number(r[i]) || 0), 0);
  });
  return { header, rows, totals };
}

/**
 * Every category the Lots page offers for this meet: each competition type ×
 * gender × age group, where "All ages" is Competition II only (and Competition
 * II is "All ages" only) when the meet runs it as one final.
 */
function lotCategories(competition) {
  const allAges = runsAllAges(competition);
  const custom = customAgeGroupsOf(competition);
  const out = [];
  for (const type of (competition.competitionTypes || []).map(toCompetitionTypeSlug)) {
    for (const [gender, word] of GENDERS) {
      const groups = sortAgeGroups([...new Set(categoryAgeGroups(competition, gender))], custom)
        .filter((g) => !allAges || (g === ALL_AGES ? type === 'competition_2' : type !== 'competition_2'));
      for (const ageGroup of groups) {
        out.push({ competitionType: type, gender, ageGroup, folder: TYPE_LABEL[type] || type, file: `${word} - ${safeName(ageGroupLabel(ageGroup, custom))}.xlsx` });
      }
    }
  }
  return out;
}

/**
 * A category's rows, sorted by lot ascending (rows with no lot last, by name).
 * Competition I is team-wise: one row per team. A final is athlete-wise: one
 * row per finalist, the lot being the athlete's own.
 *
 * @param {Object} roster - PerformanceOrderService#getOrderedRoster result
 * @returns {{header: string[], rows: Array<[number|string, string]>, drawn: boolean}}
 */
function buildLotRows(roster) {
  const items = roster.playerWise
    ? (roster.athletes || []).map((a) => ({ lot: a.lotNo, name: a.team?.name || '' }))
    : (roster.teams || []).map((t) => ({ lot: t.lotNo, name: t.name || '' }));
  items.sort((a, b) => {
    const an = typeof a.lot === 'number';
    const bn = typeof b.lot === 'number';
    if (an && bn) return a.lot - b.lot;
    if (an !== bn) return an ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return {
    header: [roster.playerWise ? 'Lot' : 'Team Lot', 'Team'],
    rows: items.map((i) => [typeof i.lot === 'number' ? i.lot : '', i.name]),
    drawn: items.some((i) => typeof i.lot === 'number'),
  };
}

const BOLD = { bold: true };

function titleRows(ws, lines) {
  lines.forEach((text, i) => {
    const row = ws.getRow(i + 1);
    row.getCell(1).value = text;
    row.getCell(1).font = i === 0 ? { bold: true, size: 14 } : {};
  });
  return lines.length + 2; // a blank row, then the table
}

function table(ws, startRow, header, rows, totals = null) {
  const head = ws.getRow(startRow);
  header.forEach((h, i) => { head.getCell(i + 1).value = h; head.getCell(i + 1).font = BOLD; });
  head.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7E2DA' } }; });
  rows.forEach((r, n) => { ws.getRow(startRow + 1 + n).values = r; });
  if (totals) {
    const t = ws.getRow(startRow + 1 + rows.length);
    t.values = totals;
    t.font = BOLD;
  }
  ws.views = [{ state: 'frozen', ySplit: startRow }];
  header.forEach((h, i) => {
    const widest = Math.max(String(h).length, ...rows.map((r) => String(r[i] ?? '').length));
    ws.getColumn(i + 1).width = Math.min(Math.max(widest + 2, 6), 40);
  });
}

class EntriesLotsExportService {
  constructor({ performanceOrderService, logger }) {
    this.orders = performanceOrderService;
    this.logger = logger;
  }

  async _meet(competitionId, populate) {
    const Competition = mongoose.model('Competition');
    let q = Competition.findById(competitionId);
    if (populate) q = q.populate('registeredTeams.team', 'name').populate('registeredTeams.coach', 'firstName lastName phone');
    const meet = await q.lean();
    if (!meet) throw new NotFoundError('Competition');
    return meet;
  }

  _meetLines(meet, what) {
    return [
      `${meet.name || 'Competition'} — ${what}`,
      [meet.place, [ddmmyyyy(meet.startDate), ddmmyyyy(meet.endDate)].filter(Boolean).join(' to ')].filter(Boolean).join(' · '),
      `Downloaded ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC`,
    ];
  }

  /** @returns {Promise<{buffer: Buffer, fileName: string}>} */
  async entriesWorkbook(competitionId) {
    const meet = await this._meet(competitionId, true);
    const { header, rows, totals } = buildEntryRows(meet);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Entries');
    const start = titleRows(ws, this._meetLines(meet, 'Paid entries'));
    table(ws, start, header, rows, totals);
    return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), fileName: `entries-${safeName(meet.name)}-${ddmmyyyy(new Date())}.xlsx` };
  }

  /** Stream the lots ZIP to `res`. */
  async streamLotsZip(competitionId, res) {
    const meet = await this._meet(competitionId, false);
    const custom = customAgeGroupsOf(meet);
    const files = [];
    for (const cat of lotCategories(meet)) {
      // eslint-disable-next-line no-await-in-loop
      const roster = await this.orders.getOrderedRoster(competitionId, cat);
      const { header, rows, drawn } = buildLotRows(roster);
      if (!rows.length) continue;
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Lots');
      const lines = this._meetLines(meet, `${cat.gender === 'Male' ? 'Boys' : 'Girls'} ${ageGroupLabel(cat.ageGroup, custom)} — ${cat.folder}`);
      lines.push(drawn ? `Lots drawn ${roster.lotsDrawnAt ? new Date(roster.lotsDrawnAt).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : ''}`.trim() : 'LOTS NOT DRAWN');
      const start = titleRows(ws, lines);
      if (!drawn) ws.getRow(lines.length).getCell(1).font = { bold: true, color: { argb: 'FFC00000' } };
      table(ws, start, header, rows);
      // eslint-disable-next-line no-await-in-loop
      files.push({ name: `${cat.folder}/${cat.file}`, buffer: Buffer.from(await wb.xlsx.writeBuffer()) });
    }

    // archiver 8: classes, not the old archiver('zip') factory.
    // eslint-disable-next-line global-require
    const { ZipArchive } = require('archiver');
    const zip = new ZipArchive({ zlib: { level: 6 } });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `lots-${safeName(meet.name)}-${ddmmyyyy(new Date())}.zip`));
    res.setHeader('Cache-Control', 'private, no-store');
    zip.on('warning', (e) => this.logger?.warn?.('Lots ZIP warning', { error: e.message }));
    zip.pipe(res);
    if (!files.length) zip.append('No category of this competition has any entries yet.\n', { name: 'README.txt' });
    for (const f of files) zip.append(f.buffer, { name: f.name });
    await zip.finalize();
  }
}

module.exports = EntriesLotsExportService;
module.exports.buildEntryRows = buildEntryRows;
module.exports.buildLotRows = buildLotRows;
module.exports.lotCategories = lotCategories;
module.exports.paidPlayers = paidPlayers;
