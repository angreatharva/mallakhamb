/**
 * Password Help Desk (docs/participation-certificates-plan.md, Part B; §9 item 3),
 * end to end: real app, real services, in-memory MongoDB.
 *
 * - the scope matrix: an Admin sees only the players, coaches and judges of the
 *   meets they run, never an admin; the Super Admin sees everyone but the owner;
 * - a code is shown in the list with no reason asked, and each showing is
 *   recorded in History (once per admin per code);
 * - the code shown works on the normal reset endpoint;
 * - the encrypted copy is gone after use and after expiry, and never plain;
 * - a simulated Gmail 429 → the banner says so and rows say held_quota;
 * - change email signs the account out everywhere.
 */

const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');

let app;
let container;
let tokenService;
let csrf;

const oid = () => new mongoose.Types.ObjectId();
const col = (name) => mongoose.connection.collection(name);
const REASON = 'Locked out at the venue desk';
const PASS = 'Correct#Pass2026';

beforeAll(() => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/test';
  const { bootstrap } = require('../../src/infrastructure/bootstrap');
  const { createApp } = require('../../src/infrastructure/createApp');
  ({ container } = bootstrap());
  app = createApp(container);
  tokenService = container.resolve('tokenService');
});

beforeEach(async () => {
  csrf = (await request(app).get('/api/csrf-token')).body.csrfToken;
  const email = container.resolve('emailService');
  email.localHeldUntil = null;
  email.ledger._settings = null;
});

afterEach(() => {
  jest.restoreAllMocks();
});

const bearer = (id, type = 'admin') => `Bearer ${tokenService.generateToken(String(id), type)}`;
const as = (id, type) => ({
  get: (path) => request(app).get(path).set('Authorization', bearer(id, type)),
  send: (method, path, body = {}) => request(app)[method](path).set('X-CSRF-Token', csrf).set('Authorization', bearer(id, type)).send(body),
});
const anon = (path, body) => request(app).post(path).set('X-CSRF-Token', csrf).send(body);

/** Mail goes nowhere, but successfully, unless a test says otherwise. */
function stubMail() {
  const email = container.resolve('emailService');
  return jest.spyOn(email.provider, 'sendEmail').mockResolvedValue({ success: true, messageId: `m-${Date.now()}`, provider: 'test' });
}

/** Wait for the background email attempt to write the row's delivery. */
async function settled(accountId) {
  for (let i = 0; i < 50; i += 1) {
    const row = await col('passwordresetrequests').findOne({ account: accountId }, { sort: { requestedAt: -1 } });
    if (row && row.delivery !== 'pending') return row;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('delivery never settled');
}

/**
 * The owner; Admin A runs meet A; Admin B runs meet B. Meet A has coach A's
 * team with player pA and judge jA on a panel. Meet B has coach B, pB, jB.
 */
async function seed() {
  const hash = await bcrypt.hash(PASS, 4);
  const ids = {
    owner: oid(), adminA: oid(), adminB: oid(), coachA: oid(), coachB: oid(), teamA: oid(), teamB: oid(),
    pA: oid(), pB: oid(), meetA: oid(), meetB: oid(), jA: oid(), jB: oid(),
  };
  await col('admins').insertMany([
    { _id: ids.owner, name: 'Owner', email: 'owner@example.com', password: hash, role: 'superadmin', isActive: true, competitions: [] },
    { _id: ids.adminA, name: 'Admin A', email: 'admina@example.com', password: hash, role: 'admin', isActive: true, competitions: [ids.meetA] },
    { _id: ids.adminB, name: 'Admin B', email: 'adminb@example.com', password: hash, role: 'admin', isActive: true, competitions: [ids.meetB] },
  ]);
  await col('coaches').insertMany([
    { _id: ids.coachA, firstName: 'Coach', lastName: 'Alpha', email: 'alpha@example.com', password: hash, isActive: true },
    { _id: ids.coachB, firstName: 'Coach', lastName: 'Beta', email: 'beta@example.com', password: hash, isActive: true },
  ]);
  await col('teams').insertMany([
    { _id: ids.teamA, name: 'Alpha Club', coach: ids.coachA, isActive: true },
    { _id: ids.teamB, name: 'Beta Club', coach: ids.coachB, isActive: true },
  ]);
  const dob = new Date('2012-05-04');
  await col('players').insertMany([
    { _id: ids.pA, firstName: 'Riya', lastName: 'Mane', email: 'riya@example.com', emailType: 'self', loginId: 'riya.mane.040512', password: hash, dateOfBirth: dob, gender: 'Female', isActive: true },
    { _id: ids.pB, firstName: 'Asha', lastName: 'Rao', email: 'asha@example.com', emailType: 'self', loginId: 'asha.rao.040512', password: hash, dateOfBirth: dob, gender: 'Female', isActive: true },
  ]);
  const year = new Date().getFullYear();
  const meet = (id, admin, team, coach, player) => ({
    _id: id, name: `Meet ${String(id).slice(-4)}`, level: 'district', place: 'Pune', year,
    startDate: new Date(Date.now() + 7 * 86400000), endDate: new Date(Date.now() + 9 * 86400000),
    competitionTypes: ['competition_1'], status: 'upcoming', isDeleted: false, admins: [admin],
    ageGroups: [{ gender: 'Female', ageGroup: 'Under14' }],
    registeredTeams: [{ _id: oid(), team, coach, gender: 'Female', isSubmitted: true, paymentStatus: 'completed',
      players: [{ _id: oid(), player, gender: 'Female', ageGroup: 'Under14' }] }],
  });
  await col('competitions').insertMany([
    meet(ids.meetA, ids.adminA, ids.teamA, ids.coachA, ids.pA),
    meet(ids.meetB, ids.adminB, ids.teamB, ids.coachB, ids.pB),
  ]);
  await col('judges').insertMany([
    { _id: ids.jA, firstName: 'Judge', lastName: 'Kale', email: 'kale@example.com', password: hash, isActive: true },
    { _id: ids.jB, firstName: 'Judge', lastName: 'More', email: 'more@example.com', password: hash, isActive: true },
  ]);
  await col('judgeassignments').insertMany([
    { _id: oid(), competition: ids.meetA, judgeAccount: ids.jA, gender: 'Female', ageGroup: 'Under14', judgeNo: 1, judgeType: 'Judge 1', competitionTypes: ['competition_1'] },
    { _id: oid(), competition: ids.meetB, judgeAccount: ids.jB, gender: 'Female', ageGroup: 'Under14', judgeNo: 1, judgeType: 'Judge 1', competitionTypes: ['competition_1'] },
  ]);
  return ids;
}

const forgot = (identifier, userType) => anon('/api/auth/forgot-password', { identifier, userType });
const list = async (actorId, prefix = 'admin') => {
  const res = await as(actorId).get(`/api/${prefix}/helpdesk/requests`);
  expect(res.status).toBe(200);
  return res.body.data;
};
const names = (data) => data.requests.map((r) => r.name).sort();

describe('scope matrix', () => {
  it('an Admin sees only the players, coaches and judges of their own meet, never an admin', async () => {
    stubMail();
    const ids = await seed();
    await forgot('riya.mane.040512', 'player');
    await forgot('asha.rao.040512', 'player');
    await forgot('alpha@example.com', 'coach');
    await forgot('beta@example.com', 'coach');
    await forgot('kale@example.com', 'judge');
    await forgot('more@example.com', 'judge');
    await forgot('adminb@example.com', 'admin');
    await forgot('owner@example.com', 'admin');

    expect(names(await list(ids.adminA))).toEqual(['Coach Alpha', 'Judge Kale', 'Riya Mane']);
    expect(names(await list(ids.adminB))).toEqual(['Asha Rao', 'Coach Beta', 'Judge More']);
    // The owner sees the other admin, but not their own account's request.
    expect(names(await list(ids.owner, 'superadmin'))).toEqual(
      ['Admin B', 'Asha Rao', 'Coach Alpha', 'Coach Beta', 'Judge Kale', 'Judge More', 'Riya Mane']
    );
  });

  it('refuses every write on an account out of scope, and search finds only accounts in scope', async () => {
    stubMail();
    const ids = await seed();
    const A = as(ids.adminA);
    expect((await A.send('post', `/api/admin/helpdesk/accounts/player/${ids.pB}/code`)).status).toBe(403);
    expect((await A.send('post', `/api/admin/helpdesk/accounts/coach/${ids.coachB}/temporary-password`, { reason: REASON })).status).toBe(403);
    expect((await A.send('post', `/api/admin/helpdesk/accounts/judge/${ids.jB}/email`, { email: 'x@example.com', reason: REASON })).status).toBe(403);
    expect((await A.send('post', `/api/admin/helpdesk/accounts/admin/${ids.adminB}/code`)).status).toBe(403);
    expect((await A.send('post', `/api/admin/helpdesk/accounts/player/${ids.pA}/code`)).status).toBe(200);

    const found = (await A.get('/api/admin/helpdesk/accounts?q=example.com')).body.data;
    expect(found.map((a) => a.name).sort()).toEqual(['Coach Alpha', 'Judge Kale', 'Riya Mane']);

    // The owner reaches any admin, but not the Super Admin account.
    const O = as(ids.owner);
    expect((await O.send('post', `/api/superadmin/helpdesk/accounts/admin/${ids.adminB}/code`)).status).toBe(200);
    expect((await O.send('post', `/api/superadmin/helpdesk/accounts/admin/${ids.owner}/code`)).status).toBe(403);
    const all = (await O.get('/api/superadmin/helpdesk/accounts?q=example.com')).body.data;
    expect(all.map((a) => a.name)).not.toContain('Owner');
    expect(all.map((a) => a.name)).toContain('Admin B');
  });

  it('players, coaches and judges cannot reach the desk at all', async () => {
    const ids = await seed();
    expect((await as(ids.coachA, 'coach').get('/api/admin/helpdesk/requests')).status).toBe(403);
    expect((await as(ids.adminA).get('/api/superadmin/helpdesk/requests')).status).toBe(403);
  });
});

describe('showing a code', () => {
  it('shows a valid code with no reason asked, records each showing once, and the code works on the normal reset screen', async () => {
    const send = stubMail();
    const ids = await seed();
    await forgot('alpha@example.com', 'coach');
    const row = await settled(ids.coachA);
    expect(row.delivery).toBe('sent');
    // Never plain on the row.
    const mailed = send.mock.calls[0][0].text.match(/\b(\d{6})\b/)[1];
    expect(row.codeEncrypted).toMatch(/^v1:/);
    expect(row.codeEncrypted).not.toContain(mailed);

    const first = await list(ids.adminA);
    expect(first.requests[0]).toMatchObject({ name: 'Coach Alpha', code: mailed, state: 'open', delivery: 'sent' });
    await list(ids.adminA); // the 15-second refresh: no second record
    await list(ids.owner, 'superadmin');

    const shown = await col('auditlogs').find({ action: 'RESET_CODE_SHOWN' }).toArray();
    expect(shown.map((r) => String(r.adminId)).sort()).toEqual([String(ids.adminA), String(ids.owner)].sort());
    expect(shown[0]).toMatchObject({ resource: 'coach', resourceId: String(ids.coachA) });
    const history = (await as(ids.owner).get(`/api/superadmin/history?action=RESET_CODE_SHOWN&since=${new Date(Date.now() - 3600e3).toISOString()}`)).body.data;
    expect(history.total).toBe(2);

    const reset = await anon('/api/auth/reset-password-otp', { identifier: 'alpha@example.com', otp: first.requests[0].code, password: 'NewPass#2026x', userType: 'coach' });
    expect(reset.status).toBe(200);

    // Used: the readable copy is gone, and the list no longer shows a code.
    const after = await col('passwordresetrequests').findOne({ _id: row._id });
    expect(after).toMatchObject({ closedReason: 'used', codeEncrypted: null });
    expect((await list(ids.adminA)).requests[0]).toMatchObject({ code: null, state: 'used' });
  });

  it('a code made at the desk is not emailed, works for a player by Player ID, and replaces the old one', async () => {
    const send = stubMail();
    const ids = await seed();
    await forgot('riya.mane.040512', 'player');
    await settled(ids.pA);
    send.mockClear();

    const res = await as(ids.adminA).send('post', `/api/admin/helpdesk/accounts/player/${ids.pA}/code`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ login: 'riya.mane.040512' });
    expect(send).not.toHaveBeenCalled();

    const rows = await col('passwordresetrequests').find({ account: ids.pA }).sort({ requestedAt: 1 }).toArray();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ closedReason: 'superseded', codeEncrypted: null });
    expect(rows[1]).toMatchObject({ delivery: 'desk', source: 'helpdesk' });
    expect((await col('auditlogs').findOne({ action: 'RESET_CODE_ISSUED' }))).toBeTruthy();

    const reset = await anon('/api/auth/reset-password-otp', { identifier: 'riya.mane.040512', otp: res.body.data.code, password: 'NewPass#2026x', userType: 'player' });
    expect(reset.status).toBe(200);
  });

  it('the encrypted copy is wiped once the code expires', async () => {
    stubMail();
    const ids = await seed();
    await forgot('kale@example.com', 'judge');
    await settled(ids.jA);
    await col('passwordresetrequests').updateMany({ account: ids.jA }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

    const data = await list(ids.adminA);
    expect(data.requests[0]).toMatchObject({ name: 'Judge Kale', code: null, state: 'expired' });
    const row = await col('passwordresetrequests').findOne({ account: ids.jA });
    expect(row).toMatchObject({ closedReason: 'expired', codeEncrypted: null });
  });

  it('stops showing new codes past 30 an hour per admin', async () => {
    stubMail();
    const ids = await seed();
    const since = new Date();
    const fill = Array.from({ length: 30 }, () => ({
      kind: 'password_reset', accountType: 'coach', account: oid(), name: 'x', requestedAt: since,
      expiresAt: new Date(Date.now() + 600e3), closedAt: null, revealedBy: [{ admin: ids.adminA, at: since }],
    }));
    await col('passwordresetrequests').insertMany(fill);
    await forgot('alpha@example.com', 'coach');
    await settled(ids.coachA);
    const data = await list(ids.adminA);
    expect(data.requests.find((r) => r.name === 'Coach Alpha')).toMatchObject({ code: null, codeHidden: 'limit' });
    expect(data.revealLimit.left).toBe(0);
  });
});

describe('Gmail daily limit', () => {
  it('a 429 from Gmail sets the banner and holds every later code as held_quota', async () => {
    const email = container.resolve('emailService');
    const quota = Object.assign(new Error('Gmail API send failed: 429 User-rate limit exceeded.'), { status: 429 });
    const send = jest.spyOn(email.provider, 'sendEmail').mockRejectedValue(quota);
    const ids = await seed();

    await forgot('alpha@example.com', 'coach');
    expect((await settled(ids.coachA)).delivery).toBe('held_quota');
    await forgot('kale@example.com', 'judge');
    expect((await settled(ids.jA)).delivery).toBe('held_quota');
    // Held without asking Gmail again, and without retries.
    expect(send).toHaveBeenCalledTimes(1);

    const data = await list(ids.adminA);
    expect(data.gmail).toMatchObject({ exhausted: true });
    expect(new Date(data.gmail.quotaExhaustedUntil).getTime()).toBeGreaterThan(Date.now() + 23 * 3600e3);
    expect(data.requests.every((r) => r.delivery === 'held_quota' && /^\d{6}$/.test(r.code))).toBe(true);
  });

  it('counts sent emails for the banner', async () => {
    stubMail();
    const ids = await seed();
    await forgot('alpha@example.com', 'coach');
    await settled(ids.coachA);
    const data = await list(ids.adminA);
    expect(data.gmail).toMatchObject({ exhausted: false, sentLast24h: 1, dailyLimit: 500 });
  });

  it('a player with no email shows as no_email, with no code until the desk makes one', async () => {
    stubMail();
    const ids = await seed();
    await col('players').updateOne({ _id: ids.pA }, { $set: { emailType: 'none' }, $unset: { email: '' } });
    await forgot('riya.mane.040512', 'player');
    const data = await list(ids.adminA);
    expect(data.requests[0]).toMatchObject({ name: 'Riya Mane', delivery: 'no_email', code: null });

    // The desk makes a code; asking again on the Forgot-password screen (which
    // makes no code for them) must not hide or break it.
    const made = await as(ids.adminA).send('post', `/api/admin/helpdesk/accounts/player/${ids.pA}/code`);
    await forgot('riya.mane.040512', 'player');
    const again = await list(ids.adminA);
    expect(again.requests.find((r) => r.delivery === 'desk')).toMatchObject({ code: made.body.data.code, state: 'open' });
    const reset = await anon('/api/auth/reset-password-otp', { identifier: 'riya.mane.040512', otp: made.body.data.code, password: 'NewPass#2026x', userType: 'player' });
    expect(reset.status).toBe(200);
  });
});

describe('temporary password and change email', () => {
  it('a temporary password needs a reason, signs the account out and works for sign-in', async () => {
    stubMail();
    const ids = await seed();
    const A = as(ids.adminA);
    expect((await A.send('post', `/api/admin/helpdesk/accounts/coach/${ids.coachA}/temporary-password`, {})).status).toBe(400);
    const res = await A.send('post', `/api/admin/helpdesk/accounts/coach/${ids.coachA}/temporary-password`, { reason: REASON });
    expect(res.status).toBe(200);
    const login = await anon('/api/coaches/login', { email: 'alpha@example.com', password: res.body.data.temporaryPassword });
    expect(login.status).toBe(200);
    const record = await col('auditlogs').findOne({ action: 'PASSWORD_RESET_BY_OWNER' });
    expect(record).toMatchObject({ adminType: 'admin', details: expect.objectContaining({ reason: REASON }) });
  });

  it('change email needs a reason, is recorded, and signs the account out everywhere', async () => {
    stubMail();
    const ids = await seed();
    const old = bearer(ids.coachA, 'coach');
    expect((await request(app).get('/api/auth/me').set('Authorization', old)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 1100)); // sign-out is recorded to the second

    const A = as(ids.adminA);
    expect((await A.send('post', `/api/admin/helpdesk/accounts/coach/${ids.coachA}/email`, { email: 'new@example.com' })).status).toBe(400);
    expect((await A.send('post', `/api/admin/helpdesk/accounts/admin/${ids.adminB}/email`, { email: 'new@example.com', reason: REASON })).status).toBe(400);
    const res = await A.send('post', `/api/admin/helpdesk/accounts/coach/${ids.coachA}/email`, { email: 'New@Example.com', reason: REASON });
    expect(res.status).toBe(200);
    expect((await col('coaches').findOne({ _id: ids.coachA })).email).toBe('new@example.com');
    expect((await request(app).get('/api/auth/me').set('Authorization', old)).status).toBe(401);
    const record = await col('auditlogs').findOne({ action: 'COACH_UPDATED' });
    expect(record.details).toMatchObject({ reason: REASON, changes: [{ field: 'email', from: 'alpha@example.com', to: 'new@example.com' }] });
  });
});

describe('switched off', () => {
  it('PASSWORD_HELPDESK_ENABLED=false: routes answer 404 and no codes are logged', async () => {
    stubMail();
    const ids = await seed();
    const config = container.resolve('config');
    const real = config.get.bind(config);
    jest.spyOn(config, 'get').mockImplementation((key) => (key === 'features.passwordHelpdesk' ? false : real(key)));
    expect((await as(ids.adminA).get('/api/admin/helpdesk/requests')).status).toBe(404);
    await forgot('alpha@example.com', 'coach');
    await new Promise((r) => setTimeout(r, 100));
    expect(await col('passwordresetrequests').countDocuments()).toBe(0);
  });
});

describe('email limit settings', () => {
  it('the Super Admin changes the limit and reserve with a reason; it is recorded and the banner reads it; an Admin cannot', async () => {
    const ids = await seed();
    const O = as(ids.owner);
    expect((await O.send('put', '/api/superadmin/helpdesk/email-settings', { dailyLimit: 400, reserve: 80 })).status).toBe(400);
    expect((await O.send('put', '/api/superadmin/helpdesk/email-settings', { dailyLimit: 50, reserve: 60, reason: REASON })).status).toBe(400);
    const res = await O.send('put', '/api/superadmin/helpdesk/email-settings', { dailyLimit: 400, reserve: 80, reason: REASON });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ dailyLimit: 400, reserve: 80 });
    const record = await col('auditlogs').findOne({ action: 'EMAIL_SETTINGS_UPDATED' });
    expect(record.details).toMatchObject({ reason: REASON, changes: expect.arrayContaining([{ field: 'dailyLimit', from: 500, to: 400 }]) });
    expect((await list(ids.adminA)).gmail).toMatchObject({ dailyLimit: 400, reserve: 80 });
    expect((await as(ids.adminA).send('put', '/api/admin/helpdesk/email-settings', { dailyLimit: 10, reserve: 1, reason: REASON })).status).toBe(404);
    expect((await as(ids.adminA).send('put', '/api/superadmin/helpdesk/email-settings', { dailyLimit: 10, reserve: 1, reason: REASON })).status).toBe(403);
  });
});
