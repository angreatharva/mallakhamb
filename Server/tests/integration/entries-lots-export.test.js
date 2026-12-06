/**
 * The entries workbook and the lots ZIP, built from a real meet and opened again.
 */
const { PassThrough } = require('stream');

// archiver 8 is ESM-only and Jest on Node 22 cannot require it; record what
// the service appends instead (the real ZIP is checked by downloading it).
const appended = [];
jest.mock('archiver', () => ({
  ZipArchive: class {
    on() {}
    pipe(res) { this.res = res; }
    append(data, { name }) { appended.push({ name, data }); }
    async finalize() {}
  },
}));
const ExcelJS = require('exceljs');
const EntriesLotsExportService = require('../../src/services/export/entries-lots-export.service');
const Competition = require('../../src/models/Competition');
const Coach = require('../../src/models/Coach');
const Team = require('../../src/models/Team');
const Player = require('../../src/models/Player');

const noopLogger = { debug() {}, info() {}, warn() {}, error() {} };
const YEAR = new Date().getUTCFullYear() + 1;

async function seed() {
  const coach = await Coach.create({ firstName: 'Rajesh', lastName: 'Amrale', email: `c${Math.random()}@example.com`, phone: '9800000001', password: 'CoachPass1' });
  const team = await Team.create({ name: 'SGAM-A', coach: coach._id });
  const unpaidTeam = await Team.create({ name: 'Unpaid Club', coach: coach._id });
  const player = (n, gender) => Player.create({
    firstName: n, lastName: 'Patil', gender, dateOfBirth: new Date(`${YEAR - 13}-07-01T00:00:00Z`), team: team._id,
    emailType: 'self', email: `${n}${Math.random()}@example.com`, phone: '9100000003', password: 'PlayerPass1',
  });
  const [a, b, c] = [await player('Aarav', 'Male'), await player('Vihaan', 'Male'), await player('Anaya', 'Female')];
  const meet = await Competition.create({
    name: `Export meet ${Math.random()}`, level: 'district', place: 'Mumbai', year: YEAR,
    startDate: new Date(`${YEAR}-12-12T00:00:00Z`), endDate: new Date(`${YEAR}-12-13T00:00:00Z`),
    playerFee: 300, competitionTypes: ['competition_1'], apparatusConfig: { competition_1: ['Pole Mallakhamb'] },
    ageGroups: [{ gender: 'Male', ageGroup: 'Under14' }, { gender: 'Female', ageGroup: 'Under14' }],
    registeredTeams: [
      { team: team._id, coach: coach._id, isActive: true, isSubmitted: true, paymentStatus: 'completed', paymentAmount: 900, submittedAt: new Date(`${YEAR - 1}-11-18T10:00:00Z`),
        players: [a, b, c].map((x) => ({ player: x._id, gender: x.gender, ageGroup: 'Under14' })) },
      { team: unpaidTeam._id, coach: coach._id, isActive: true, isSubmitted: false, paymentStatus: 'pending', players: [] },
    ],
  });
  return { meet, team };
}

/** A response stand-in that collects what is piped into it. */
function fakeRes() {
  const res = new PassThrough();
  const chunks = [];
  res.headers = {};
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.on('data', (d) => chunks.push(d));
  res.body = () => Buffer.concat(chunks);
  return res;
}

describe('entries and lots downloads', () => {
  test('the entries workbook lists the paid team with its counts', async () => {
    const { meet } = await seed();
    const service = new EntriesLotsExportService({ performanceOrderService: null, logger: noopLogger });
    const { buffer, fileName } = await service.entriesWorkbook(meet._id);
    expect(fileName).toMatch(/^entries-Export meet .+\.xlsx$/);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.getWorksheet('Entries');
    const rows = [];
    ws.eachRow((row) => rows.push(row.values.slice(1)));
    const header = rows.find((r) => r[0] === '#');
    expect(header).toEqual(['#', 'Team', 'Coach', 'Coach phone', 'Boys Under 14', 'Boys total', 'Girls Under 14', 'Girls total', 'Total players', 'Amount paid (₹)', 'Paid on']);
    const data = rows.filter((r) => r[0] === 1);
    expect(data).toEqual([[1, 'SGAM-A', 'Rajesh Amrale', '9800000001', 2, 2, 1, 1, 3, 900, `18-11-${YEAR - 1}`]]);
    expect(rows.some((r) => r.includes('Unpaid Club'))).toBe(false);
    expect(wb.worksheets).toHaveLength(1);
  });

  test('the lots ZIP has one workbook per category with entries', async () => {
    const { meet, team } = await seed();
    const orders = {
      getOrderedRoster: async (id, cat) => ({
        playerWise: false,
        lotsDrawnAt: new Date(),
        teams: cat.gender === 'Male' ? [{ _id: team._id, name: 'SGAM-A', lotNo: 1 }] : [],
      }),
    };
    const service = new EntriesLotsExportService({ performanceOrderService: orders, logger: noopLogger });
    const res = fakeRes();
    appended.length = 0;
    await service.streamLotsZip(meet._id, res);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(/lots-Export meet/);
    // the girls' category has no entries, so no file
    expect(appended.map((a) => a.name)).toEqual(['Competition I/Boys - Under 14.xlsx']);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(appended[0].data);
    const rows = [];
    wb.getWorksheet('Lots').eachRow((row) => rows.push(row.values.slice(1)));
    expect(rows.slice(-2)).toEqual([['Team Lot', 'Team'], [1, 'SGAM-A']]);
    expect(rows[0][0]).toContain('Boys Under 14 — Competition I');
  });

  test('an unknown meet is a 404, not an empty file', async () => {
    const service = new EntriesLotsExportService({ performanceOrderService: null, logger: noopLogger });
    await expect(service.entriesWorkbook('64b000000000000000000000')).rejects.toMatchObject({ statusCode: 404 });
  });
});
