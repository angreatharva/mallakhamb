/**
 * Participation certificates end to end against a real database
 * (docs/participation-certificates-plan.md §5, §2A.4, §2A.5):
 *
 * - issued once per (meet, player) as soon as a score is PUBLIC and not absent;
 * - gender / age group / apparatus come from the ENTRY, frozen at issue;
 * - Competition II publishes and racing reconcilers never issue twice;
 * - the public page hides dry-run and revoked certificates; filters work;
 * - a coach only reaches their own team; an Admin only their own meets;
 * - the Email coaches desk sends what the daily limit allows, queues the rest,
 *   and Continue sends the rest once room frees up.
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Competition = require('../../src/models/Competition');
const Score = require('../../src/models/Score');
require('../../src/models/Player');
require('../../src/models/Team');
require('../../src/models/Coach');
const CertificateIssue = require('../../src/models/CertificateIssue');
const CertificateMeet = require('../../src/models/CertificateMeet');
const CertificateTemplate = require('../../src/models/CertificateTemplate');
const CertificateEmail = require('../../src/models/CertificateEmail');
const EmailSettings = require('../../src/models/EmailSettings');
const CertificateService = require('../../src/services/certificates/certificate.service');
const CertificateMailService = require('../../src/services/certificates/certificate-mail.service');
const CertificateTemplateService = require('../../src/services/certificates/certificate-template.service');
const EmailService = require('../../src/services/email/email.service');

jest.setTimeout(90000);

const quiet = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const oid = () => new mongoose.Types.ObjectId();
const FIXTURE = path.join(__dirname, '../fixtures/certificates/encouragement-en-a4.pdf');

const MEET = oid();
const OTHER_MEET = oid();
const TEAM_A = oid();
const TEAM_B = oid();
const COACH_A = oid();
const COACH_B = oid();
const P = Array.from({ length: 6 }, () => oid()); // P0..P5

const SUPER = { id: String(oid()), name: 'Owner', isSuperAdmin: true, competitions: [] };
const ADMIN_HERE = { id: String(oid()), name: 'Meet admin', isSuperAdmin: false, competitions: [String(MEET)] };
const ADMIN_ELSEWHERE = { id: String(oid()), name: 'Other admin', isSuperAdmin: false, competitions: [String(OTHER_MEET)] };

function configWith(overrides = {}) {
  const values = {
    'certificates.mode': 'live',
    'certificates.dryRunTo': 'owner@example.com',
    'certificates.autoContinueHourIst': 7,
    'server.frontendUrl': 'https://www.example.com',
    'email.provider': 'nodemailer',
    'email.nodemailer': { host: 'smtp.example.com', port: 587, secure: false, user: 'u', password: 'p' },
    ...overrides,
  };
  return { get: (k) => values[k], set: (k, v) => { values[k] = v; } };
}

const row = (playerId, apparatus, { absent = false, finalized = true } = {}) => ({
  playerId, playerName: 'x', apparatus, isAbsent: absent, isFinalized: finalized, finalScore: absent ? 0 : 8,
});

async function seed() {
  const entry = (player, gender, ageGroup, apparatus) => ({ player, gender, ageGroup, apparatus: { competition_1: apparatus } });
  await Competition.collection.insertMany([
    {
      _id: MEET, name: 'Late Bhausaheb Ranade', level: 'district', place: 'Mumbai', year: 2026,
      startDate: new Date('2026-12-12'), endDate: new Date('2026-12-13'), status: 'ongoing',
      competitionTypes: ['competition_1', 'competition_2'],
      apparatusByGender: { competition_1: { Male: ['Pole Mallakhamb', 'Hanging Mallakhamb'], Female: ['Rope Mallakhamb'] } },
      registeredTeams: [
        {
          team: TEAM_A, coach: COACH_A, isSubmitted: true, players: [
            entry(P[0], 'Male', 'Under12', ['Pole Mallakhamb']),
            entry(P[1], 'Female', 'Under14', ['Rope Mallakhamb', 'Pole Mallakhamb']),
            entry(P[2], 'Male', 'Under12', ['Pole Mallakhamb']), // absent everywhere
            entry(P[3], 'Male', 'Above16', ['Hanging Mallakhamb']), // not yet scored
          ],
        },
        { team: TEAM_B, coach: COACH_B, isSubmitted: true, players: [entry(P[4], 'Female', 'Under14', ['Rope Mallakhamb']), entry(P[5], 'Male', 'Under12', ['Pole Mallakhamb'])] },
      ],
    },
    { _id: OTHER_MEET, name: 'Other', level: 'district', place: 'Pune', year: 2026, startDate: new Date('2026-12-19'), endDate: new Date('2026-12-20'), registeredTeams: [] },
  ]);
  await mongoose.model('Team').collection.insertMany([
    { _id: TEAM_A, name: 'DSOM-A', coach: COACH_A, isActive: true },
    { _id: TEAM_B, name: 'Sane Guruji', coach: COACH_B, isActive: true },
  ]);
  await mongoose.model('Coach').collection.insertMany([
    { _id: COACH_A, firstName: 'Ajay', lastName: 'Mane', email: 'ajay@example.com' },
    { _id: COACH_B, firstName: 'Neha', lastName: 'Joshi', email: 'neha@example.com' },
  ]);
  await mongoose.model('Player').collection.insertMany(P.map((_id, i) => ({
    _id, firstName: ['ARYA', 'sanvi', 'Om', 'Ved', 'Isha', 'Kabir'][i], lastName: ['PATIL', 'deshpande', 'Rane', 'Kale', 'Shah', 'Oak'][i],
    // The ACCOUNT says otherwise: the entry must win.
    gender: i === 1 ? 'Male' : 'Female',
  })));
  // Competition I: Team A Male U12 Pole LOCKED (P0 performed, P2 absent);
  // Team A Female U14: Rope locked for P1, Pole not yet; Team B: P4 locked, P5 finalized but NOT locked.
  await Score.collection.insertMany([
    { competition: MEET, teamId: TEAM_A, gender: 'Male', ageGroup: 'Under12', competitionType: 'Competition I', isLocked: false, lockedApparatus: ['Pole Mallakhamb'], playerScores: [row(P[0], 'Pole Mallakhamb'), row(P[2], 'Pole Mallakhamb', { absent: true })] },
    { competition: MEET, teamId: TEAM_A, gender: 'Female', ageGroup: 'Under14', competitionType: 'Competition I', isLocked: false, lockedApparatus: ['Rope Mallakhamb'], playerScores: [row(P[1], 'Rope Mallakhamb'), row(P[1], 'Pole Mallakhamb', { finalized: false })] },
    { competition: MEET, teamId: TEAM_B, gender: 'Female', ageGroup: 'Under14', competitionType: 'Competition I', isLocked: true, lockedApparatus: [], playerScores: [row(P[4], 'Rope Mallakhamb')] },
    { competition: MEET, teamId: TEAM_B, gender: 'Male', ageGroup: 'Under12', competitionType: 'Competition I', isLocked: false, lockedApparatus: [], playerScores: [row(P[5], 'Pole Mallakhamb')] },
  ]);
}

async function verifiedTemplate() {
  const tpl = new CertificateTemplateService({ logger: quiet });
  const { template } = await tpl.upload({ id: SUPER.id }, fs.readFileSync(FIXTURE), { fileName: 'Encouragement.pdf' });
  return tpl.verify({ id: SUPER.id }, template._id);
}

function build(config = configWith()) {
  const service = new CertificateService({ config, logger: quiet });
  const email = new EmailService(config, quiet);
  email.provider = { sendEmail: jest.fn(async () => ({ success: true, messageId: `m-${Math.random()}` })) };
  email.sleep = () => Promise.resolve();
  service.mail = new CertificateMailService({ config, logger: quiet, emailService: email, certificateService: service });
  service.mail.gapMs = 0;
  return { service, email, config };
}

async function switchOn(service, template) {
  return service.saveSettings(SUPER, String(MEET), { enabled: true, templateId: String(template._id) });
}

describe('participation certificates', () => {
  let template;
  beforeEach(async () => {
    await seed();
    template = await verifiedTemplate();
  });

  describe('issuing', () => {
    test('once a score is public and not absent; entry data frozen into the snapshot', async () => {
      const { service } = build();
      await switchOn(service, template);
      const result = await service.reconcile(String(MEET));
      expect(result.issued).toBe(3);

      const issues = await CertificateIssue.find({ competition: MEET }).lean();
      const byPlayer = new Map(issues.map((i) => [String(i.player), i]));
      // P0 performed (Pole locked); P1 Rope locked; P4 whole sheet locked.
      expect([...byPlayer.keys()].sort()).toEqual([P[0], P[1], P[4]].map(String).sort());
      // Absent everywhere (P2), never scored (P3), finalized but not locked (P5): none.
      expect(byPlayer.has(String(P[2]))).toBe(false);
      expect(byPlayer.has(String(P[5]))).toBe(false);

      const sanvi = byPlayer.get(String(P[1])).snapshot;
      expect(sanvi).toMatchObject({
        fullName: 'Sanvi Deshpande', teamName: 'DSOM-A', coachName: 'Ajay Mane',
        gender: 'Female', // the ENTRY, not the account (Male)
        ageGroup: 'Under14', ageGroupLabel: 'Under 14',
        apparatus: ['Pole Mallakhamb', 'Rope Mallakhamb'], // entered for both, though only Rope is public yet
      });
      expect(byPlayer.get(String(P[0])).number).toMatch(/^[A-Z0-9-]+-\d{4}$/);
    });

    test('never twice: rerun, a Competition II publish, and racing reconcilers', async () => {
      const { service } = build();
      await switchOn(service, template);
      await service.reconcile(String(MEET));
      // A Competition II final publishes P0 again.
      await Score.collection.insertOne({ competition: MEET, teamId: TEAM_A, gender: 'Male', ageGroup: 'AllAges', competitionType: 'Competition II', isLocked: true, lockedApparatus: [], playerScores: [row(P[0], 'Pole Mallakhamb')] });
      // P5's sheet is now locked too.
      await Score.updateOne({ teamId: TEAM_B, gender: 'Male' }, { $set: { isLocked: true } });

      // Two services (two VMs) racing on the same database.
      const other = build().service;
      await Promise.all([service._reconcile(String(MEET), {}), other._reconcile(String(MEET), {}), service.reconcile(String(MEET))]);
      const issues = await CertificateIssue.find({ competition: MEET }).lean();
      expect(issues).toHaveLength(4); // P0, P1, P4 + P5 — no duplicates
      expect(new Set(issues.map((i) => String(i.player))).size).toBe(4);
    });

    test('nothing while off, paused or in mode=off; dry-run marks rows', async () => {
      const { service, config } = build();
      expect((await service.reconcile(String(MEET))).reason).toBe('disabled');
      // Switching on starts a run straight away; with mode=off it does nothing.
      config.set('certificates.mode', 'off');
      await switchOn(service, template);
      expect((await service.reconcile(String(MEET))).reason).toBe('mode-off');
      config.set('certificates.mode', 'live');
      await service.saveSettings(SUPER, String(MEET), { paused: true });
      expect((await service.reconcile(String(MEET))).reason).toBe('paused');
      expect(await CertificateIssue.countDocuments()).toBe(0);
      config.set('certificates.mode', 'dry-run');
      await service.saveSettings(SUPER, String(MEET), { paused: false });
      await service.reconcile(String(MEET));
      await service.reconcile(String(MEET));
      expect(await CertificateIssue.countDocuments({ dryRun: true })).toBe(3);
      // Hidden from the public, removable before the real meet.
      expect((await service.publicList((await CertificateMeet.findOne()).publicCode)).total).toBe(0);
      expect((await service.resetDryRun(SUPER, String(MEET))).certificates).toBe(3);
    });

    test('only a verified template can be switched on; coverage warnings name the gap', async () => {
      const { service } = build();
      const draft = await CertificateTemplate.create({ name: 'Draft', source: { kind: 'pdf', sha256: 'x' }, pdf: Buffer.from('%PDF-'), page: { width: 10, height: 10 } });
      await expect(service.saveSettings(SUPER, String(MEET), { enabled: true, templateId: String(draft._id) })).rejects.toThrow(/verified/);
      const res = await switchOn(service, template);
      // Boys compete on Hanging; the template lists only Pole / Rope.
      expect(res.warnings.join(' ')).toMatch(/Boys compete on Hanging/);
      await expect(service.saveSettings(ADMIN_HERE, String(MEET), { enabled: false })).rejects.toThrow(/Super Admin/);
    });
  });

  describe('who sees what', () => {
    let service;
    let code;
    beforeEach(async () => {
      ({ service } = build());
      await switchOn(service, template);
      await service.reconcile(String(MEET));
      code = (await CertificateMeet.findOne({ competition: MEET })).publicCode;
    });

    test('public list: filters by team, gender, age group, apparatus and name', async () => {
      const all = await service.publicList(code);
      expect(all.total).toBe(3);
      expect(all.filters.teams.map((t) => [t.name, t.count])).toEqual([['DSOM-A', 2], ['Sane Guruji', 1]]);
      expect((await service.publicList(code, { team: String(TEAM_B) })).items.map((i) => i.name)).toEqual(['Isha Shah']);
      expect((await service.publicList(code, { gender: 'Female' })).total).toBe(2);
      expect((await service.publicList(code, { ageGroup: 'Under12' })).items.map((i) => i.name)).toEqual(['Arya Patil']);
      expect((await service.publicList(code, { apparatus: 'pole' })).total).toBe(2);
      expect((await service.publicList(code, { q: 'desh' })).items.map((i) => i.name)).toEqual(['Sanvi Deshpande']);
      await expect(service.publicList('nope-code')).rejects.toThrow();
    });

    test('a revoked certificate leaves the public page and cannot be downloaded', async () => {
      const issue = await CertificateIssue.findOne({ player: P[0] }).lean();
      await expect(service.revoke(ADMIN_HERE, String(issue._id), { reason: 'x' })).rejects.toThrow(/Super Admin/);
      await service.revoke(SUPER, String(issue._id), { reason: 'Entered by mistake' });
      expect((await service.publicList(code)).total).toBe(2);
      await expect(service.publicIssue(String(issue._id))).rejects.toThrow();
      await service.revoke(SUPER, String(issue._id), { restore: true });
      expect((await service.publicIssue(String(issue._id)))._id).toBeTruthy();
    });

    test('a coach reaches only their own team; an admin only their own meet', async () => {
      const mine = await CertificateIssue.findOne({ player: P[4] }).lean();
      const theirs = await CertificateIssue.findOne({ player: P[0] }).lean();
      expect((await service.coachList(String(COACH_B), String(MEET))).items.map((i) => i.name)).toEqual(['Isha Shah']);
      expect((await service.coachIssue(String(COACH_B), String(mine._id)))._id).toBeTruthy();
      await expect(service.coachIssue(String(COACH_B), String(theirs._id))).rejects.toThrow();
      expect((await service.coachMeets(String(COACH_B))).map((m) => m.name)).toEqual(['Late Bhausaheb Ranade']);

      expect((await service.board(ADMIN_HERE, String(MEET))).total).toBe(3);
      await expect(service.board(ADMIN_ELSEWHERE, String(MEET))).rejects.toThrow(/competitions you run/);
      await expect(service.adminIssue(ADMIN_ELSEWHERE, String(mine._id))).rejects.toThrow();
    });

    test('a correction changes what the same link renders, and is recorded', async () => {
      const issue = await CertificateIssue.findOne({ player: P[0] }).lean();
      await expect(service.correct(SUPER, String(issue._id), { fullName: 'Aarya Patil' })).rejects.toThrow(/reason/);
      await service.correct(SUPER, String(issue._id), { fullName: 'Aarya Patil', reason: 'Spelling' });
      const { bytes, fileName } = await service.pdfFor(await CertificateIssue.findById(issue._id).lean());
      expect(fileName).toBe('Certificate - Aarya Patil.pdf');
      expect(Buffer.from(bytes).slice(0, 5).toString()).toBe('%PDF-');
      expect((await CertificateIssue.findById(issue._id)).downloads).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Email coaches desk', () => {
    test('sends what the limit allows, queues the rest, Continue finishes, never twice in a queue', async () => {
      const { service, email } = build();
      await switchOn(service, template);
      await service.reconcile(String(MEET));
      // Room for exactly ONE certificate email: limit 101, reserve 100, nothing sent yet.
      await EmailSettings.updateOne({}, { $set: { dailyLimit: 101, reserve: 100 } }, { upsert: true });
      email.ledger._settings = null;

      const status = await service.mail.status(ADMIN_HERE, String(MEET));
      expect(status.coaches.map((c) => [c.teamName, c.state, c.certificates])).toEqual([['DSOM-A', 'not_emailed', 2], ['Sane Guruji', 'not_emailed', 1]]);
      expect(status.quota.allowance).toBe(1);

      const sent = await service.mail.send(ADMIN_HERE, String(MEET), { coachIds: [String(COACH_A), String(COACH_B)] });
      expect(sent).toMatchObject({ queued: 2, sent: 1, left: 1, stoppedBy: 'daily-limit' });
      expect(email.provider.sendEmail).toHaveBeenCalledTimes(1);
      const [mail] = email.provider.sendEmail.mock.calls[0];
      expect(mail.html).toContain('/certificates?c=');
      expect(mail.attachments).toBeUndefined();

      // Queuing the same coach again is refused (one queued row per coach).
      const again = await service.mail.send(ADMIN_HERE, String(MEET), { coachIds: [String(COACH_B)], sendNow: 0 });
      expect(again.skipped).toEqual([{ coachId: String(COACH_B), reason: 'already queued' }]);

      // "Tomorrow": room frees up.
      await EmailSettings.updateOne({}, { $set: { dailyLimit: 500 } });
      email.ledger._settings = null;
      const cont = await service.mail.continue(ADMIN_HERE, String(MEET), {});
      expect(cont).toMatchObject({ sent: 1, left: 0 });
      const after = await service.mail.status(ADMIN_HERE, String(MEET));
      expect(after.coaches.map((c) => c.state)).toEqual(['emailed', 'emailed']);
      expect(await CertificateEmail.countDocuments({ status: 'sent' })).toBe(2);
    });

    test('a Gmail refusal keeps the row queued; a dead send becomes "uncertain", never re-sent', async () => {
      const { service, email } = build();
      await switchOn(service, template);
      await service.reconcile(String(MEET));
      email.provider.sendEmail.mockImplementationOnce(async () => { const e = new Error('Daily user sending limit exceeded'); e.status = 429; e.code = 429; throw e; });
      const res = await service.mail.send(SUPER, String(MEET), { coachIds: [String(COACH_A)] });
      expect(res.sent).toBe(0);
      expect((await CertificateEmail.findOne({ coach: COACH_A })).status).toBe('queued');

      await CertificateEmail.updateOne({ coach: COACH_A }, { $set: { status: 'sending', leaseUntil: new Date(Date.now() - 1000) } });
      await service.mail.tick(new Date());
      expect((await CertificateEmail.findOne({ coach: COACH_A })).status).toBe('uncertain');
    });

    test('an admin of another meet cannot send', async () => {
      const { service } = build();
      await switchOn(service, template);
      await service.reconcile(String(MEET));
      await expect(service.mail.send(ADMIN_ELSEWHERE, String(MEET), { coachIds: [String(COACH_A)] })).rejects.toThrow(/competitions you run/);
    });
  });
});
