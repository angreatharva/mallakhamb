/**
 * Walk-in desk: several teams from one sheet (docs/walk-in-excel-bulk-import/PLAN.md).
 * Owner decisions O1–O4, Q1–Q7, Q-A, Q-B (2026-12-16).
 */

const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const WalkInService = require('../../src/services/walk-in/walk-in.service');
const WalkInExcelService = require('../../src/services/walk-in/excel.service');
const TeamReopenService = require('../../src/services/registration/team-reopen.service');
const CorrectionService = require('../../src/services/superadmin/correction.service');
const CoachService = require('../../src/services/user/coach.service');
const CoachPlayerService = require('../../src/services/user/coach-player.service');
const WalkInRegistrationRepository = require('../../src/repositories/walk-in-registration.repository');
const CompetitionRepository = require('../../src/repositories/competition.repository');
const CoachRepository = require('../../src/repositories/coach.repository');
const TeamRepository = require('../../src/repositories/team.repository');
const PlayerRepository = require('../../src/repositories/player.repository');
const TransactionRepository = require('../../src/repositories/transaction.repository');
const AuditLogRepository = require('../../src/repositories/audit-log.repository');
const PlayerTeamService = require('../../src/services/team/player-team.service');
const AuditLog = require('../../src/models/AuditLog');
const Competition = require('../../src/models/Competition');
const Coach = require('../../src/models/Coach');
const Team = require('../../src/models/Team');
const Player = require('../../src/models/Player');
const WalkInRegistration = require('../../src/models/WalkInRegistration');
const { AuthorizationError, ConflictError, ValidationError } = require('../../src/errors');

const noopLogger = { debug() {}, info() {}, warn() {}, error() {} };
const config = {
  get: (key) => ({
    'jwt.secret': 'j'.repeat(40),
    'payments.discount': { enabled: true, code: 'FREE-ENTRY-2026' },
  }[key]),
};

const day = (iso) => new Date(`${iso}T00:00:00.000Z`);
const thisYear = new Date().getUTCFullYear();
const ageYear = thisYear + 1;
/** DD/MM/YYYY for a player `age` on 31 Dec of the meet year. */
const ddmm = (age, dd = '15', mm = '06') => `${dd}/${mm}/${ageYear - age}`;

const HEAD = ['#', 'Team Name', 'Coach Name', 'Coach Email', 'Coach Phone', 'Coach Password', 'Player Password', 'Player Name', 'Date of Birth', 'Gender', 'Age Group', 'Apparatus'];
const RAJESH = ['SGAM', 'Rajesh Amrale', 'rajesh.amrale@example.com', '9876543210', 'CoachPass1', 'Players2026'];
const SUNIL = ['SSA', 'Sunil Kale', 'sunil.kale@example.com', '9822012345', 'SunilPass1', 'Kids2026x'];

async function sheet(rows, head = HEAD) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(head);
  rows.forEach((r, i) => ws.addRow([i + 1, ...r]));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function meet(overrides = {}) {
  return Competition.create({
    name: `Bulk Open ${Math.random()}`,
    level: 'district',
    place: 'Thane',
    year: thisYear,
    startDate: day(`${thisYear + 1}-01-20`),
    endDate: day(`${thisYear + 1}-01-22`),
    playerFee: 100,
    maxTeamSize: 6,
    competitionTypes: ['competition_1'],
    apparatusConfig: { competition_1: ['Pole Mallakhamb', 'Rope Mallakhamb', 'Hanging Mallakhamb'] },
    ...overrides,
  });
}

function build() {
  const coachRepository = new CoachRepository(noopLogger);
  const teamRepository = new TeamRepository(noopLogger);
  const playerRepository = new PlayerRepository(noopLogger);
  const competitionRepository = new CompetitionRepository(noopLogger);
  const auditLogRepository = new AuditLogRepository(noopLogger);
  const coachService = new CoachService(
    coachRepository, teamRepository, noopLogger, null, null,
    competitionRepository, playerRepository, config, new TransactionRepository(noopLogger)
  );
  const perPlayerMail = jest.fn();
  const coachPlayerService = new CoachPlayerService({
    coachRepository, playerRepository, teamRepository,
    otpService: { notifyCoachOfPlayerId: perPlayerMail }, config, logger: noopLogger,
  });
  const authenticationService = {
    register: async (payload) => ({ user: (await Coach.create(payload)).toObject() }),
  };
  const correctionService = new CorrectionService({ auditLogRepository, adminRepository: null, logger: noopLogger });
  const teamReopenService = new TeamReopenService({ competitionRepository, correctionService, teamRepository, logger: noopLogger });
  const summaryMail = jest.fn();
  const service = new WalkInService({
    walkInRegistrationRepository: new WalkInRegistrationRepository(noopLogger),
    competitionRepository, coachRepository, teamRepository, playerRepository,
    authenticationService, coachService, coachPlayerService,
    teamReopenService, excelService: new WalkInExcelService(),
    auditLogRepository, otpService: { notifyCoachOfPlayerIds: summaryMail }, ocrClient: null, config, logger: noopLogger,
  });
  const playerTeamService = new PlayerTeamService({
    playerRepository, teamRepository, auditLogRepository, otpService: { notifyLevelTeamSet: jest.fn() }, logger: noopLogger,
  });
  for (const s of [service, coachService, coachPlayerService]) s.playerTeamService = playerTeamService;
  return { service, perPlayerMail, summaryMail };
}

const superAdmin = () => ({ id: new mongoose.Types.ObjectId(), userType: 'superadmin', user: { role: 'superadmin' } });
const adminOf = (...meets) => ({ id: new mongoose.Types.ObjectId(), userType: 'admin', user: { role: 'admin', competitions: meets.map((m) => m._id) } });

const counts = async () => Promise.all([Coach, Team, Player, WalkInRegistration].map((M) => M.countDocuments()));

/** Import, submit every team's form and pay it with the discount code. */
async function importAndPay(service, actor, competition, file) {
  const { teams } = await service.startExcel(actor, competition._id, file, {});
  for (const t of teams.filter((x) => x.state === 'ready')) {
    const view = await service.view(actor, t.draftId);
    await service.saveRows(actor, t.draftId, { rows: view.rows, guardianConsent: true });
    await service.submit(actor, t.draftId);
    await service.redeemDiscount(actor, t.draftId, 'FREE-ENTRY-2026');
  }
  return teams;
}

beforeAll(async () => {
  await Player.init();
  await Coach.init();
});

describe('reading a sheet of teams', () => {
  const excel = new WalkInExcelService();

  test("the owner's sheet: rows grouped into teams by coach email, # kept, names split, DD/MM read day first", async () => {
    const file = await sheet([
      [...RAJESH, 'Atharva Rajesh Angre', '08/09/2002', 'Male', '', 'Pole, Hanging'],
      [...RAJESH, 'Mayur Pashte', '28/11/2002', 'M', 'Above 18', 'pole'],
      [...SUNIL, 'Riya Kale', '14/03/2012', 'Girl', 'U14', 'Pole + Rope'],
    ]);
    const { teams, rowCount } = await excel.parseTeams(file);
    expect(rowCount).toBe(3);
    expect(teams.map((t) => [t.key, t.teamName, t.rows.length])).toEqual([
      ['rajesh.amrale@example.com', 'SGAM', 2], ['sunil.kale@example.com', 'SSA', 1],
    ]);
    expect(teams[0].coach).toMatchObject({ firstName: 'Rajesh', lastName: 'Amrale', phone: '9876543210', password: 'CoachPass1', playerPassword: 'Players2026' });
    expect(teams[0].rows[0]).toMatchObject({
      excelRow: 2, number: '1', firstName: 'ATHARVA', lastName: 'RAJESH ANGRE', dateOfBirth: '2002-09-08', gender: 'Male',
      apparatus: ['Pole Mallakhamb', 'Hanging Mallakhamb'], issues: [],
    });
    expect(teams[1].rows[0]).toMatchObject({ gender: 'Female', ageGroupText: 'U14', apparatus: ['Pole Mallakhamb', 'Rope Mallakhamb'] });
  });

  test('a CSV reads the same, and team details written once are carried down', async () => {
    const csv = [HEAD.join(','), `1,SGAM,Rajesh Amrale,rajesh.amrale@example.com,9876543210,CoachPass1,Players2026,Om Joshi,05/08/2016,Male,,Pole`,
      `2,,,,,,,Ved Joshi,06/08/2016,Male,,"Pole, Rope"`].join('\n');
    const { teams, format } = await excel.parseTeams(Buffer.from(csv));
    expect(format).toBe('csv');
    expect(teams).toHaveLength(1);
    expect(teams[0].rows[1]).toMatchObject({ firstName: 'VED', dateOfBirth: '2016-08-06', apparatus: ['Pole Mallakhamb', 'Rope Mallakhamb'] });
  });

  test('bad cells are row issues; a coach with two team names or two passwords is a team problem; a missing column refuses the file', async () => {
    const file = await sheet([
      [...RAJESH, 'Solo', '08/09/02', 'X', '', 'Ladder'],
      ['SGAM-B', 'Rajesh Amrale', 'rajesh.amrale@example.com', '9876543210', 'Other1Pass', 'Players2026', 'Om Rane', '31/02/2014', 'Male', '', 'Pole'],
    ]);
    const { teams } = await excel.parseTeams(file);
    expect(teams[0].rows[0].issues.map((i) => i.field)).toEqual(['lastName', 'dateOfBirth', 'gender', 'apparatus']);
    expect(teams[0].rows[0].issues[1].message).toMatch(/year in full/);
    expect(teams[0].rows[1].issues[0].message).toMatch(/Could not read/);
    expect(teams[0].problems.join(' ')).toMatch(/SGAM and SGAM-B/);
    expect(teams[0].problems.join(' ')).toMatch(/Coach Password is different/);

    await expect(excel.parseTeams(await sheet([[...RAJESH, 'Om Rane', '01/01/2014', 'Male', '']], HEAD.slice(0, 11))))
      .rejects.toThrow(/missing: Apparatus/);
    await expect(excel.parseTeams(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0])))
      .rejects.toBeInstanceOf(ValidationError);
  });

  test('the template is MKXL2 and keeps dates as text', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await excel.template());
    const ws = wb.getWorksheet('Players');
    expect(ws.getRow(1).values.slice(1, 13)).toEqual(['#', 'Team Name', 'Coach Name', 'Coach Email', 'Coach Phone', 'Coach Password', 'Player Password', 'Player Name', 'Date of Birth (DD/MM/YYYY)', 'Gender', 'Age Group (optional)', 'Apparatus']);
    expect(ws.getCell('I2').numFmt).toBe('@');
  });
});

describe('preview and import', () => {
  test('preview writes nothing; Confirm creates each coach, team and form; passwords never come back', async () => {
    const { service } = build();
    const competition = await meet();
    const actor = superAdmin();
    const file = await sheet([
      [...RAJESH, 'Atharva Angre', ddmm(11), 'Male', '', 'Pole'],
      [...RAJESH, 'Mayur Pashte', ddmm(9, '01', '02'), 'Male', 'Under 12', 'Pole, Rope'],
      [...SUNIL, 'Riya Kale', ddmm(12), 'Female', '', 'Rope'],
    ]);

    const before = await counts();
    const preview = await service.previewExcel(actor, competition._id, file);
    expect(await counts()).toEqual(before);
    expect(JSON.stringify(preview)).not.toMatch(/CoachPass1|Players2026|SunilPass1|Kids2026x/);
    expect(preview.totals).toMatchObject({ teams: 2, rows: 3, new: 3, importable: 3, expectedFee: 300 });
    expect(preview.teams[0]).toMatchObject({ coach: { state: 'new', passwords: { coach: 'ok', player: 'ok' } }, team: { state: 'new', name: 'SGAM' }, entry: { state: 'none' } });
    expect(preview.teams[0].rows.map((r) => r.ageGroup)).toEqual(['Under12', 'Under12']);

    const { teams } = await service.startExcel(actor, competition._id, file, { expect: preview.fingerprint, fileName: 'teams.xlsx' });
    expect(teams.map((t) => [t.teamName, t.state, t.added])).toEqual([['SGAM', 'ready', 2], ['SSA', 'ready', 1]]);

    const rajesh = await Coach.findOne({ email: 'rajesh.amrale@example.com' }).select('+password +playerDefaultPassword');
    expect(await rajesh.comparePassword('CoachPass1')).toBe(true);
    const pw = await service.coachDefaultPassword(actor, rajesh._id);
    expect(pw).toMatchObject({ readable: true, password: 'Players2026' });
    expect(await Team.countDocuments({ coach: rajesh._id })).toBe(1);

    // Confirming twice adds nobody twice.
    const again = await service.startExcel(actor, competition._id, file, {});
    expect(again.teams.map((t) => [t.state, t.added])).toEqual([['ready', 0], ['ready', 0]]);
    expect(await Coach.countDocuments({ email: /example\.com$/ })).toBe(2);
    expect((await WalkInRegistration.findById(teams[0].draftId)).rows).toHaveLength(2);

    const audits = await AuditLog.find({ action: { $regex: /^WALK_IN_/ } }).lean();
    expect(JSON.stringify(audits)).not.toMatch(/CoachPass1|Players2026/);
  });

  test('submit sends one Player ID mail per team, none per player; the same sheet again is all "already mapped"', async () => {
    const { service, perPlayerMail, summaryMail } = build();
    const competition = await meet();
    const actor = superAdmin();
    const rows = [
      [...RAJESH, 'Atharva Angre', ddmm(11), 'Male', '', 'Pole'],
      [...RAJESH, 'Mayur Pashte', ddmm(11, '02', '03'), 'Male', '', 'Pole'],
    ];
    await importAndPay(service, actor, competition, await sheet(rows));
    expect(perPlayerMail).not.toHaveBeenCalled();
    await new Promise((r) => setImmediate(r));
    expect(summaryMail).toHaveBeenCalledTimes(1);
    expect(summaryMail.mock.calls[0][1]).toHaveLength(2);

    const before = await counts();
    // Same sheet, apparatus changed on one row: still mapped, kept as entered.
    const changed = await sheet([rows[0], [...RAJESH, 'Mayur Pashte', ddmm(11, '02', '03'), 'Male', '', 'Pole, Rope']]);
    const preview = await service.previewExcel(actor, competition._id, changed);
    expect(preview.totals).toMatchObject({ mapped: 2, critical: 0, importable: 0, expectedFee: 0 });
    expect(preview.teams[0].entry).toMatchObject({ state: 'submitted', needsUnlock: false });
    expect(preview.teams[0].rows[1].notes.join(' ')).toMatch(/kept as entered/);
    expect(preview.teams[0].rows[0].player.loginId).toMatch(/^atharva\.angre\./);
    const { teams } = await service.startExcel(actor, competition._id, changed, {});
    expect(teams[0]).toMatchObject({ state: 'all-mapped' });
    expect(await counts()).toEqual(before);
  });

  test('a paid team with one new row: unlock asked for that team only; after unlock only the newcomer is added and charged', async () => {
    const { service } = build();
    const competition = await meet();
    const actor = superAdmin();
    const rows = [[...RAJESH, 'Atharva Angre', ddmm(11), 'Male', '', 'Pole']];
    await importAndPay(service, actor, competition, await sheet(rows));

    const bigger = await sheet([...rows, [...RAJESH, 'Om Rane', ddmm(10), 'Male', '', 'Pole']]);
    const preview = await service.previewExcel(actor, competition._id, bigger);
    expect(preview.teams[0]).toMatchObject({ entry: { needsUnlock: true }, totals: { mapped: 1, new: 1, expectedFee: 100 } });
    const first = await service.startExcel(actor, competition._id, bigger, {});
    expect(first.teams[0]).toMatchObject({ state: 'unlock-needed', coach: { email: 'rajesh.amrale@example.com' } });

    await service.unlockTeam(actor, { competitionId: competition._id, coachId: first.teams[0].coach._id, reason: 'Two more players from the sheet' });
    const { teams } = await service.startExcel(actor, competition._id, bigger, { team: 'rajesh.amrale@example.com' });
    expect(teams[0]).toMatchObject({ state: 'ready', added: 1 });
    const view = await service.view(actor, teams[0].draftId);
    await service.saveRows(actor, teams[0].draftId, { rows: view.rows, guardianConsent: true });
    const submitted = await service.submit(actor, teams[0].draftId);
    expect(submitted.registration.fees).toMatchObject({ newPlayers: 1, paidPlayers: 1, total: 100 });
  });

  test("an existing coach's passwords are ignored; a gender that contradicts the account is critical", async () => {
    const { service } = build();
    const competition = await meet();
    const actor = superAdmin();
    const rows = [[...RAJESH, 'Atharva Angre', ddmm(11), 'Male', '', 'Pole']];
    await importAndPay(service, actor, competition, await sheet(rows));

    const other = ['SGAM', 'Rajesh Amrale', 'rajesh.amrale@example.com', '9876543210', 'Hijack123X', 'Hijack123Y'];
    const preview = await service.previewExcel(actor, competition._id, await sheet([[...other, 'Atharva Angre', ddmm(11), 'Female', '', 'Pole']]));
    expect(preview.teams[0].coach).toMatchObject({ state: 'existing', passwords: { coach: 'ignored', player: 'ignored' } });
    expect(preview.teams[0].rows[0]).toMatchObject({ status: 'critical' });
    expect(preview.teams[0].rows[0].issues[0].message).toMatch(/registered as a boy/);
    const coach = await Coach.findOne({ email: 'rajesh.amrale@example.com' }).select('+password');
    expect(await coach.comparePassword('CoachPass1')).toBe(true);
  });

  test('critical rows and teams are left out; the rest imports (Q-B); the same child in two teams is caught', async () => {
    const { service } = build();
    const competition = await meet();
    const actor = superAdmin();
    const weak = ['JMA', 'Jaya More', 'jaya.more@example.com', '9000000001', 'weak', 'weak'];
    const file = await sheet([
      [...RAJESH, 'Atharva Angre', ddmm(11), 'Male', '', 'Pole'],
      [...RAJESH, 'Too Young', ddmm(2), 'Male', '', 'Pole'],
      [...SUNIL, 'Atharva Angre', ddmm(11), 'Male', '', 'Pole'],
      [...weak, 'Isha More', ddmm(10), 'Female', '', 'Pole'],
    ]);
    const preview = await service.previewExcel(actor, competition._id, file);
    const [sgam, ssa, jma] = preview.teams;
    expect(sgam.rows.map((r) => r.status)).toEqual(['new', 'critical']);
    expect(ssa.rows[0].issues[0].message).toMatch(/Also listed for SGAM in row 2/);
    expect(jma.critical).toMatch(/Coach Password is too weak/);

    const { teams } = await service.startExcel(actor, competition._id, file, {});
    expect(teams.map((t) => t.state)).toEqual(['ready', 'nothing', 'not-imported']);
    expect(teams[0].added).toBe(1);
    expect(await Coach.countDocuments({ email: 'jaya.more@example.com' })).toBe(0);

    const report = new ExcelJS.Workbook();
    await report.xlsx.load(await service.excelReport(actor, competition._id, file));
    const text = JSON.stringify(report.getWorksheet('Import report').getSheetValues());
    expect(text).toMatch(/Not imported/);
    expect(text).not.toMatch(/CoachPass1|weak"/);
  });

  test('a lookalike coach under another email must be chosen; a middle name is a "check" against the existing child', async () => {
    const { service } = build();
    const competition = await meet();
    const actor = superAdmin();
    await importAndPay(service, actor, competition, await sheet([[...RAJESH, 'Atharva Angre', ddmm(11), 'Male', '', 'Pole']]));

    const other = await meet();
    const moved = ['SGAM', 'Rajesh Amrale', 'rajesh.new@example.com', '9876543210', 'CoachPass1', 'Players2026'];
    const file = await sheet([[...moved, 'Atharva Rajesh Angre', ddmm(11), 'Male', '', 'Pole']]);
    const first = await service.previewExcel(actor, other._id, file);
    expect(first.teams[0].coach.state).toBe('choose');
    const rajesh = first.teams[0].coach.candidates[0];

    const chosen = await service.previewExcel(actor, other._id, file, JSON.stringify({ c: { 'rajesh.new@example.com': String(rajesh._id) } }));
    expect(chosen.teams[0].coach).toMatchObject({ state: 'existing', email: 'rajesh.amrale@example.com' });
    expect(chosen.teams[0].rows[0].status).toBe('check');
    const pick = String(chosen.teams[0].rows[0].matches[0]._id);
    const linked = await service.previewExcel(actor, other._id, file, JSON.stringify({ c: { 'rajesh.new@example.com': String(rajesh._id) }, m: { 2: pick } }));
    expect(linked.teams[0].rows[0]).toMatchObject({ status: 'registered', player: { loginId: expect.stringMatching(/^atharva\.angre\./) } });
  });

  test('scope, lock and a changed preview', async () => {
    const { service } = build();
    const competition = await meet();
    const file = await sheet([[...RAJESH, 'Atharva Angre', ddmm(11), 'Male', '', 'Pole']]);
    await expect(service.previewExcel(adminOf(await meet()), competition._id, file)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(service.startExcel(superAdmin(), competition._id, file, { expect: 'ab'.repeat(16) })).rejects.toBeInstanceOf(ConflictError);
    expect(await Coach.countDocuments({ email: 'rajesh.amrale@example.com' })).toBe(0);
    const admin = adminOf(competition);
    const { teams } = await service.startExcel(admin, competition._id, file, {});
    expect(teams[0].state).toBe('ready');
  });
});

describe('age group written on the sheet', () => {
  test('"Under 16" uses the custom group when the meet runs the COP one only for the other gender (M.S.S.A, 2026-12-16)', async () => {
    const { service } = build();
    const competition = await meet({
      ageGroups: [
        { gender: 'Male', ageGroup: 'Under14' }, { gender: 'Female', ageGroup: 'Under14' },
        { gender: 'Female', ageGroup: 'Under16' }, { gender: 'Male', ageGroup: 'CustomUnder16' },
      ],
      customAgeGroups: [{ key: 'CustomUnder16', label: 'Under 16', minAge: null, maxAge: 16 }],
    });
    const preview = await service.previewExcel(superAdmin(), competition._id, await sheet([
      [...RAJESH, 'Swayam Kamble', ddmm(15), 'Male', 'Under 16', 'Pole'],
      [...RAJESH, 'Palavi Wani', ddmm(15), 'Female', 'Under 16', 'Rope'],
      [...RAJESH, 'Malhaar Athalye', ddmm(13), 'Male', 'Under 14', 'Pole'],
    ]));
    const rows = preview.teams[0].rows;
    expect(rows.map((r) => r.status)).toEqual(['new', 'new', 'new']);
    expect(rows.map((r) => r.ageGroup)).toEqual(['CustomUnder16', 'Under16', 'Under14']);
  });
});
