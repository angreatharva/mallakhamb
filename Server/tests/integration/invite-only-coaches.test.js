/**
 * Invite-only meets (user rule 2026-12-14), end to end: real app, in-memory DB.
 *
 * State, National and International meets: a coach sees and enters one only
 * when the meet's Admin (or the Super Admin) invited them, or their team is
 * already entered. District meets stay open.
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
});

const bearer = (id, type) => `Bearer ${tokenService.generateToken(String(id), type)}`;
const as = (id, type, meet) => {
  const add = (r) => {
    r.set('Authorization', bearer(id, type));
    if (meet) r.set('x-competition-id', String(meet));
    return r;
  };
  return {
    get: (path) => add(request(app).get(path)),
    put: (path, body) => add(request(app).put(path).set('X-CSRF-Token', csrf).send(body)),
    post: (path, body) => add(request(app).post(path).set('X-CSRF-Token', csrf).send(body)),
  };
};

async function seed() {
  const hash = await bcrypt.hash('Correct#Pass2026', 4);
  const ids = {
    owner: oid(), admin: oid(), invited: oid(), outsider: oid(), entered: oid(),
    teamInvited: oid(), teamOutsider: oid(), teamEntered: oid(), state: oid(), district: oid(),
  };
  await col('admins').insertMany([
    { _id: ids.owner, name: 'Owner', email: 'owner@example.com', password: hash, role: 'superadmin', isActive: true, competitions: [] },
    { _id: ids.admin, name: 'Admin', email: 'admin@example.com', password: hash, role: 'admin', isActive: true, competitions: [ids.state] },
  ]);
  await col('coaches').insertMany([
    { _id: ids.invited, firstName: 'Coach', lastName: 'Invited', email: 'inv@example.com', password: hash, isActive: true },
    { _id: ids.outsider, firstName: 'Coach', lastName: 'Outsider', email: 'out@example.com', password: hash, isActive: true },
    { _id: ids.entered, firstName: 'Coach', lastName: 'Entered', email: 'ent@example.com', password: hash, isActive: true },
  ]);
  await col('teams').insertMany([
    { _id: ids.teamInvited, name: 'Invited Club', coach: ids.invited, isActive: true },
    { _id: ids.teamOutsider, name: 'Outsider Club', coach: ids.outsider, isActive: true },
    { _id: ids.teamEntered, name: 'Entered Club', coach: ids.entered, isActive: true },
  ]);
  const meet = (id, level, extra = {}) => ({
    _id: id, name: `${level} meet`, level, place: 'Pune', year: new Date().getFullYear(),
    startDate: new Date(Date.now() + 7 * 86400000), endDate: new Date(Date.now() + 9 * 86400000),
    competitionTypes: ['competition_1'], status: 'upcoming', isDeleted: false, admins: [ids.admin],
    ageGroups: [{ gender: 'Male', ageGroup: 'Under14' }], registeredTeams: [], invitedCoaches: [], ...extra,
  });
  await col('competitions').insertMany([
    meet(ids.state, 'state', {
      registeredTeams: [{ _id: oid(), team: ids.teamEntered, coach: ids.entered, players: [], isSubmitted: false, paymentStatus: 'pending', isActive: true }],
    }),
    meet(ids.district, 'district'),
  ]);
  return ids;
}

const openMeets = async (coach) => {
  const res = await as(coach, 'coach').get('/api/coaches/competitions/open');
  expect(res.status).toBe(200);
  return res.body.data.map((c) => c.level).sort();
};
const enter = (coach, team, meet) => as(coach, 'coach').post(`/api/coaches/team/${team}/register-competition`, { competitionId: String(meet) });

describe('invite-only meets', () => {
  it('hides a State meet from a coach nobody invited, and refuses their entry', async () => {
    const ids = await seed();
    expect(await openMeets(ids.outsider)).toEqual(['district']);
    expect((await enter(ids.outsider, ids.teamOutsider, ids.state)).status).toBe(403);
    expect((await enter(ids.outsider, ids.teamOutsider, ids.district)).status).toBe(200);
  });

  it('a coach already entered stays in without an invite', async () => {
    const ids = await seed();
    expect(await openMeets(ids.entered)).toEqual(['district', 'state']);
  });

  it('the meet\'s admin invites a coach, who then sees and enters it', async () => {
    const ids = await seed();
    const admin = as(ids.admin, 'admin', ids.state);

    const before = await admin.get('/api/admin/invited-coaches');
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({ level: 'state', inviteOnly: true, invited: [] });
    expect(before.body.data.entered).toEqual([String(ids.entered)]);
    expect(before.body.data.coaches.find((c) => c._id === String(ids.invited))).toMatchObject({ name: 'Coach Invited', teams: ['Invited Club'] });

    const saved = await admin.put('/api/admin/invited-coaches', { coachIds: [String(ids.invited), String(oid())] });
    expect(saved.status).toBe(200);
    // An id that is no coach is dropped.
    expect(saved.body.data.invited).toEqual([String(ids.invited)]);

    expect(await openMeets(ids.invited)).toEqual(['district', 'state']);
    expect((await enter(ids.invited, ids.teamInvited, ids.state)).status).toBe(200);
  });

  it('the super admin keeps the list for any meet; bad ids are refused', async () => {
    const ids = await seed();
    const owner = as(ids.owner, 'superadmin');
    const res = await owner.put('/api/superadmin/invited-coaches', { competitionId: String(ids.state), coachIds: [String(ids.outsider)] });
    expect(res.status).toBe(200);
    expect((await owner.get(`/api/superadmin/invited-coaches?competitionId=${ids.state}`)).body.data.invited).toEqual([String(ids.outsider)]);
    expect((await owner.put('/api/superadmin/invited-coaches', { competitionId: String(ids.state), coachIds: ['nope'] })).status).toBe(400);
  });

  it('an admin cannot read or edit the list of a meet they do not run', async () => {
    const ids = await seed();
    // The seeded admin runs the State meet only.
    const other = as(ids.admin, 'admin', ids.district);
    expect((await other.get('/api/admin/invited-coaches')).status).toBe(403);
    expect((await other.put('/api/admin/invited-coaches', { coachIds: [] })).status).toBe(403);
  });
});
