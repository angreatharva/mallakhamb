/**
 * Competition requests (docs/competition-requests-plan.md), end to end: real
 * app, in-memory DB, only the mail provider replaced.
 */

const mongoose = require('mongoose');
const request = require('supertest');

const OWNERS = ['owner-one@example.com', 'owner-two@example.com'];
const oid = () => new mongoose.Types.ObjectId();
const col = (name) => mongoose.connection.collection(name);
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const flush = () => new Promise((resolve) => { setTimeout(resolve, 150); });

let app;
let container;
let csrf;
let mails;
let superAdmin;

beforeAll(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/test';
  process.env.COMPETITION_REQUEST_EMAILS = OWNERS.join(', ');
  const { bootstrap } = require('../../src/infrastructure/bootstrap');
  const { createApp } = require('../../src/infrastructure/createApp');
  ({ container } = bootstrap());
  app = createApp(container);
  await require('../../src/models/Competition').init(); // the unique indexes
  await require('../../src/models/Admin').init();
});

beforeEach(async () => {
  csrf = (await request(app).get('/api/csrf-token')).body.csrfToken;
  mails = [];
  jest.spyOn(container.resolve('emailService'), 'sendNotification').mockImplementation(async (to, data) => { mails.push({ to, ...data }); });
  superAdmin = oid();
  await col('admins').insertOne({ _id: superAdmin, name: 'Owner', email: 'sa@example.com', password: 'x', role: 'superadmin', isActive: true, competitions: [] });
});

afterEach(async () => { await flush(); jest.restoreAllMocks(); });

const post = (path, body, who) => {
  const r = request(app).post(path).set('X-CSRF-Token', csrf);
  if (who) r.set('Authorization', `Bearer ${container.resolve('tokenService').generateToken(String(who.id), who.type)}`);
  return r.send(body);
};
const sa = () => ({ id: superAdmin, type: 'superadmin' });
const list = async () => (await request(app).get('/api/superadmin/competition-requests')
  .set('Authorization', `Bearer ${container.resolve('tokenService').generateToken(String(superAdmin), 'superadmin')}`)).body.data;

const form = (competition = {}, requester = {}) => ({
  requester: { name: 'Asha Patil', organisation: 'Pune Club', email: 'Asha@Example.com', phone: '+91 98200 12345', message: 'Hello', ...requester },
  competition: {
    name: 'Pune Open', level: 'district', place: 'Pune', startDate: day(40), endDate: day(42),
    registrationOpenDate: day(5), feeDueDate: day(30), playerFee: 300, lateFee: 50, apparatusFees: { 'Pole Mallakhamb': 100 },
    maxTeamSize: 6, competitionTypes: ['competition_1'],
    apparatusByGender: { competition_1: { Male: ['Pole Mallakhamb'], Female: ['Rope Mallakhamb'] } },
    ageGroups: [{ gender: 'Male', ageGroup: 'Under14' }, { gender: 'Female', ageGroup: 'CustomUnder11' }],
    customAgeGroups: [{ key: 'CustomUnder11', label: 'Under 11', minAge: null, maxAge: 11 }],
    description: 'A & B', ...competition,
  },
});
const send = (competition, requester) => post('/api/public/competition-requests', form(competition, requester));
const approve = (id, body = {}) => post(`/api/superadmin/competition-requests/${id}/approve`, body, sa());

describe('sending a request', () => {
  it('saves it and mails each owner once, not the organiser', async () => {
    const res = await send();
    expect(res.body).toEqual({ success: true, message: 'Request sent.' });
    expect(res.status).toBe(201);
    await flush();
    expect(mails.map((m) => m.to).sort()).toEqual(OWNERS);
    expect(mails[0].message).toContain('+91 98200 12345');
    const [saved] = await list();
    expect(saved).toMatchObject({ status: 'pending', requester: { email: 'asha@example.com' }, competition: { name: 'Pune Open', description: 'A & B' } });
    expect(await col('competitions').countDocuments()).toBe(0);
  });

  it('drops every field a visitor may not set', async () => {
    await send({ _id: String(oid()), registeredTeams: [{ team: String(oid()) }], admins: [String(oid())], status: 'completed', isDeleted: true, createdBy: String(oid()), legacyFinals: true });
    const [{ competition }] = await list();
    for (const key of ['_id', 'registeredTeams', 'admins', 'status', 'isDeleted', 'createdBy', 'legacyFinals']) expect(competition).not.toHaveProperty(key);
  });

  it.each([
    ['a past start date', { startDate: day(-3) }, /future/],
    ['an end before the start', { endDate: day(39) }, /End date/],
    ['a fee deadline after the start', { feeDueDate: day(41) }, /last date to pay/i],
    ['a type with no apparatus', { apparatusByGender: {} }, /at least one apparatus/],
    ['no age group', { ageGroups: [] }, /age group/],
    ['an unknown level', { level: 'galactic' }, /Level must be/],
    ['no team size', { maxTeamSize: null }, /team size/i],
    ['no fee', { playerFee: '' }, /fee/],
    ['an object for a name', { name: { $gt: '' } }, /name is required/],
    ['a negative apparatus fee', { apparatusFees: { 'Pole Mallakhamb': -1 } }, /zero or more/],
  ])('refuses %s', async (_what, change, message) => {
    const res = await send(change);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(message);
    expect(await list()).toEqual([]);
  });

  it('refuses a bad email or phone, and an empty body', async () => {
    expect((await send({}, { email: 'nope' })).status).toBe(400);
    expect((await send({}, { phone: '123' })).status).toBe(400);
    expect((await post('/api/public/competition-requests', {})).status).toBe(400);
  });

  it('refuses a name, place and year already used', async () => {
    await send();
    const [r] = await list();
    expect((await approve(r._id)).status).toBe(200);
    expect((await send()).status).toBe(409);
  });

  it('takes at most three waiting requests from one email', async () => {
    for (const n of [1, 2, 3]) expect((await send({ name: `Meet ${n}` })).status).toBe(201);
    expect((await send({ name: 'Meet 4' })).status).toBe(409);
  });

  it('keeps the request when the mail fails, and stops mailing after 20 in a day', async () => {
    container.resolve('emailService').sendNotification.mockRejectedValue(new Error('quota'));
    expect((await send()).status).toBe(201);
    await flush();
    const sender = container.resolve('emailService').sendNotification;
    expect(sender).toHaveBeenCalledTimes(2);
    await col('competitionrequests').insertMany(Array.from({ length: 20 }, () => ({ status: 'rejected', createdAt: new Date() })));
    expect((await send({ name: 'One more' })).status).toBe(201);
    await flush();
    expect(sender).toHaveBeenCalledTimes(2);
  });

  it('ignores a bot that fills the hidden field', async () => {
    expect((await post('/api/public/competition-requests', { ...form(), website: 'http://spam' })).status).toBe(201);
    expect(await list()).toEqual([]);
  });
});

describe('deciding', () => {
  it('only the Super Admin can list or decide', async () => {
    await send();
    const [r] = await list();
    for (const who of [undefined, { id: oid(), type: 'coach' }, { id: oid(), type: 'admin' }]) {
      expect([401, 403]).toContain((await post(`/api/superadmin/competition-requests/${r._id}/approve`, {}, who)).status);
      expect([401, 403]).toContain((await post(`/api/superadmin/competition-requests/${r._id}/reject`, { reason: 'because' }, who)).status);
    }
    expect((await request(app).get('/api/superadmin/competition-requests')).status).toBe(401);
    expect(await col('competitions').countDocuments()).toBe(0);
  });

  it('approve creates the meet as sent, with an Admin account scoped to it, and mails the organiser', async () => {
    await send();
    const [r] = await list();
    await flush(); mails.length = 0;
    expect((await approve(r._id)).status).toBe(200);

    const meet = await col('competitions').findOne({});
    expect(meet).toMatchObject({
      name: 'Pune Open', level: 'district', place: 'Pune', playerFee: 300, lateFee: 50, maxTeamSize: 6, status: 'upcoming',
      apparatusFees: { 'Pole Mallakhamb': 100 }, apparatusConfig: { competition_1: ['Pole Mallakhamb', 'Rope Mallakhamb'] },
      customAgeGroups: [{ key: 'CustomUnder11', label: 'Under 11', maxAge: 11 }], registeredTeams: [],
    });
    expect(meet.year).toBe(new Date(day(40)).getUTCFullYear());
    expect(meet.startDate.toISOString().slice(0, 10)).toBe(day(40));
    const admin = await col('admins').findOne({ email: 'asha@example.com' });
    expect(admin).toMatchObject({ role: 'admin', name: 'Asha Patil' });
    expect(admin.competitions.map(String)).toEqual([String(meet._id)]);
    expect(meet.admins.map(String)).toEqual([String(admin._id)]);

    await flush();
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: 'asha@example.com', actionUrl: expect.stringContaining('/forgot-password?role=admin') });
    expect(await list()).toMatchObject([{ status: 'approved', decidedBy: String(superAdmin) }]);
  });

  it('approving twice, one after the other or at once, leaves one meet', async () => {
    await send();
    const [r] = await list();
    await Promise.all([approve(r._id), approve(r._id)]);
    expect((await approve(r._id)).status).toBe(409);
    expect(await col('competitions').countDocuments()).toBe(1);
    expect(await col('admins').countDocuments({ email: 'asha@example.com' })).toBe(1);
  });

  it('a failure part-way leaves it pending, and approving again finishes it', async () => {
    await send();
    const [r] = await list();
    const Requests = require('../../src/models/CompetitionRequest');
    jest.spyOn(Requests, 'findOneAndUpdate').mockImplementationOnce(() => ({ lean: () => Promise.reject(new Error('lost connection')) }));
    expect((await approve(r._id)).status).toBe(500);
    expect(await list()).toMatchObject([{ status: 'pending' }]);
    expect((await post(`/api/superadmin/competition-requests/${r._id}/reject`, { reason: 'changed my mind' }, sa())).status).toBe(409);
    expect((await approve(r._id)).status).toBe(200);
    expect(await col('competitions').countDocuments()).toBe(1);
  });

  it('reuses an Admin account, takes picked admins, and can give the organiser no access', async () => {
    const mine = oid(); const other = oid();
    await col('admins').insertMany([
      { _id: mine, name: 'Asha', email: 'asha@example.com', password: 'x', role: 'admin', isActive: true, competitions: [] },
      { _id: other, name: 'Other', email: 'other@example.com', password: 'x', role: 'admin', isActive: true, competitions: [] },
    ]);
    await send(); await send({ name: 'Second meet' });
    const [one, two] = await list();
    expect((await approve(one._id)).status).toBe(200);
    expect((await approve(two._id, { giveRequesterAccess: false, adminIds: [String(other)] })).status).toBe(200);
    expect((await col('admins').findOne({ _id: mine })).competitions.map(String)).toEqual([one._id]);
    expect((await col('admins').findOne({ _id: other })).competitions.map(String)).toEqual([two._id]);
    expect((await approve(one._id, { adminIds: ['nope'] })).status).toBe(400);
  });

  it('refuses a deactivated account and a start date that has passed', async () => {
    await send();
    const [r] = await list();
    await col('admins').insertOne({ _id: oid(), name: 'Asha', email: 'asha@example.com', password: 'x', role: 'admin', isActive: false });
    expect((await approve(r._id)).status).toBe(409);
    await col('competitionrequests').updateOne({}, { $set: { 'competition.startDate': new Date(Date.now() - 1000) } });
    expect((await approve(r._id)).body.error.message).toMatch(/start date has passed/);
    expect(await col('competitions').countDocuments()).toBe(0);
  });

  it('reject needs a reason and mails it', async () => {
    await send();
    const [r] = await list();
    await flush(); mails.length = 0;
    const reject = (reason) => post(`/api/superadmin/competition-requests/${r._id}/reject`, { reason }, sa());
    expect((await reject('')).status).toBe(400);
    expect((await reject('Dates clash')).status).toBe(200);
    await flush();
    expect(mails).toMatchObject([{ to: 'asha@example.com', message: expect.stringContaining('Dates clash') }]);
    expect((await approve(r._id)).status).toBe(409);
  });
});
