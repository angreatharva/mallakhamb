/**
 * The Super Admin pays to add one player: the browser and the webhook can each
 * finish it, alone or together, and the player is added exactly once.
 *
 * On a replica set, unlike the other suites: "exactly once" rests on a real
 * MongoDB transaction, which a standalone server refuses.
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const SECRET = 'test_razorpay_key_secret_add_player';
const mockRazorpay = { payments: new Map(), orders: new Map() };

jest.mock('razorpay', () => jest.fn().mockImplementation(() => ({
  payments: { fetch: async (id) => mockRazorpay.payments.get(id) },
  orders: {
    fetch: async (id) => mockRazorpay.orders.get(id),
    create: async ({ amount, notes }) => {
      const order = { id: `order_P${mockRazorpay.orders.size}`, amount, notes };
      mockRazorpay.orders.set(order.id, order);
      return order;
    },
  },
})));

const saved = {};
const env = { RAZORPAY_KEY_ID: 'rzp_test_add_player', RAZORPAY_KEY_SECRET: SECRET, RAZORPAY_WEBHOOK_SECRET: SECRET };
const col = (name) => mongoose.connection.collection(name);
const oid = () => new mongoose.Types.ObjectId();
const hmac = (text) => crypto.createHmac('sha256', SECRET).update(text).digest('hex');

let replSet;
let superAdminService;
let paymentService;
let ids;

beforeAll(async () => {
  await mongoose.disconnect(); // the shared setup's standalone server
  // Initiated through mongoose: MongoMemoryReplSet's own driver cannot connect here.
  replSet = await MongoMemoryServer.create({ instance: { replSet: 'rs0' } });
  const host = `127.0.0.1:${replSet.instanceInfo.port}`;
  await mongoose.connect(`mongodb://${host}/test?directConnection=true`);
  await mongoose.connection.db.admin().command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host }] } });
  while (!(await mongoose.connection.db.admin().command({ hello: 1 })).isWritablePrimary) {
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
  Object.assign(env, {
    JWT_SECRET: process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef',
    MONGODB_URI: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/test',
  });
  for (const [key, value] of Object.entries(env)) { saved[key] = process.env[key]; process.env[key] = value; }
  const { bootstrap } = require('../../src/infrastructure/bootstrap');
  const { container } = bootstrap();
  superAdminService = container.resolve('superAdminService');
  paymentService = container.resolve('paymentService');
  superAdminService.authenticationService = null; // no mail
  for (const name of ['Player', 'Transaction', 'PlayerPaymentOrder', 'Competition']) {
    await mongoose.model(name).createIndexes();
  }
}, 60000);

afterAll(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await mongoose.disconnect();
  await replSet.stop();
});

beforeEach(async () => {
  mockRazorpay.payments.clear();
  mockRazorpay.orders.clear();
  ids = { coach: oid(), team: oid(), meet: oid(), owner: oid() };
  await col('coaches').insertOne({ _id: ids.coach, firstName: 'Add', lastName: 'Coach', email: 'add.coach@example.com', isActive: true });
  await col('teams').insertOne({ _id: ids.team, name: 'Add Team', coach: ids.coach, isActive: true });
  const day = 86400000;
  await col('competitions').insertOne({
    _id: ids.meet, name: 'Add Meet', place: 'Pune', year: 2026, level: 'district', status: 'upcoming',
    startDate: new Date(Date.now() + 20 * day), endDate: new Date(Date.now() + 21 * day),
    playerFee: 100, apparatusFees: { 'Pole Mallakhamb': 50 }, competitionTypes: ['competition_1'], isDeleted: false,
    ageGroups: [{ gender: 'Male', ageGroup: 'Under14' }],
    registeredTeams: [{ _id: oid(), team: ids.team, coach: ids.coach, players: [], isActive: true, isSubmitted: true, paymentStatus: 'completed' }],
  });
});

const form = (extra = {}) => ({
  firstName: 'Aarav', lastName: 'Patil', email: 'aarav.patil@example.com',
  // Ten in the meet's year, whatever year the suite runs in.
  dateOfBirth: `${new Date(Date.now() + 20 * 86400000).getUTCFullYear() - 10}-03-04`,
  gender: 'Male', ageGroup: 'Under14', password: 'PlayerSecret1',
  teamId: String(ids.team), competitionId: String(ids.meet),
  apparatus: { competition_1: ['Pole Mallakhamb'] }, ...extra,
});

/** Create the order as the page does, then pay it at Razorpay. */
async function pay(data = form()) {
  const { order } = await superAdminService.createPlayerPaymentOrder(ids.owner, data);
  const paymentId = `pay_${order.id}`;
  mockRazorpay.payments.set(paymentId, {
    id: paymentId, order_id: order.id, amount: order.amount * 100, status: 'captured', method: 'upi',
    created_at: Math.floor(Date.now() / 1000),
  });
  return { razorpay_order_id: order.id, razorpay_payment_id: paymentId, razorpay_signature: hmac(`${order.id}|${paymentId}`) };
}
const browser = (payload, data = form()) => superAdminService.verifyPaymentAndAddPlayer(ids.owner, data, payload);
const webhook = (payload) => {
  const body = { event: 'payment.captured', payload: { payment: { entity: mockRazorpay.payments.get(payload.razorpay_payment_id) } } };
  const raw = JSON.stringify(body);
  return paymentService.reconcileWebhook(raw, hmac(raw), body);
};

async function expectAddedOnce() {
  const players = await col('players').find({}).toArray();
  expect(players).toHaveLength(1);
  const [entry] = (await col('competitions').findOne({ _id: ids.meet })).registeredTeams;
  expect(entry.players.map((p) => String(p.player))).toEqual([String(players[0]._id)]);
  expect(entry.paidEntries.map((p) => String(p.player))).toEqual([String(players[0]._id)]);
  const rows = await col('transactions').find({}).toArray();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ type: 'player_add', source: 'superadmin', amount: 150, paymentStatus: 'completed' });
  expect(await col('playerpaymentorders').countDocuments()).toBe(0);
  return players[0];
}

it('the webhook alone adds the player, who can sign in with the chosen password', async () => {
  expect(await webhook(await pay())).toEqual({ processed: true });
  const player = await expectAddedOnce();
  expect(await require('bcryptjs').compare('PlayerSecret1', player.password)).toBe(true);
});

it('the browser alone adds the player, and later webhooks change nothing', async () => {
  const payload = await pay();
  expect(await browser(payload)).toMatchObject({ firstName: 'Aarav', verified: true });
  await webhook(payload);
  await expectAddedOnce();
});

it('the browser is told it worked when the webhook was first', async () => {
  const payload = await pay();
  await webhook(payload);
  const player = await browser(payload);
  expect(String(player.id)).toBe(String((await expectAddedOnce())._id));
});

it.each([
  ['with an email', {}],
  // Nothing about this player is unique, so only the payment id stops a double.
  ['with no email', { email: undefined, emailType: 'none', guardian: { name: 'Parent', phone: '9876543210' } }],
])('both at the same moment add the player once — %s', async (_, extra) => {
  const data = form(extra);
  const payload = await pay(data);
  const [fromBrowser, fromWebhook] = await Promise.allSettled([browser(payload, data), webhook(payload)]);
  expect(fromBrowser).toMatchObject({ status: 'fulfilled', value: { firstName: 'Aarav' } });
  // A webhook that lost the race may fail; Razorpay sends it again.
  if (fromWebhook.status === 'rejected') await webhook(payload);
  await expectAddedOnce();
});

it('leaves nothing behind when the payment cannot be recorded', async () => {
  const payload = await pay();
  const create = jest.spyOn(superAdminService.transactionRepository, 'create').mockRejectedValueOnce(new Error('db down'));
  await expect(webhook(payload)).rejects.toThrow('db down');
  create.mockRestore();
  expect(await col('players').countDocuments()).toBe(0);
  expect((await col('competitions').findOne({ _id: ids.meet })).registeredTeams[0].players).toHaveLength(0);

  await webhook(payload);
  await expectAddedOnce();
});

it('refuses before charging what it would refuse after', async () => {
  await expect(pay(form({ ageGroup: 'Under10' }))).rejects.toThrow(/not available/);
  await expect(pay(form({ password: 'short' }))).rejects.toThrow(/password/i);
  await expect(pay(form({ email: '' }))).rejects.toThrow(/Email is required/);
  expect(mockRazorpay.orders.size).toBe(0);
});

it('keeps the saved form unreadable in the database', async () => {
  await pay();
  const text = JSON.stringify(await col('playerpaymentorders').findOne({}));
  expect(text).not.toMatch(/Aarav|aarav|PlayerSecret1/);
});

it('records the money for review when the player can no longer be added', async () => {
  const payload = await pay();
  await col('competitions').updateOne({ _id: ids.meet }, { $set: { ageGroups: [] } });
  await webhook(payload);
  await webhook(payload);

  expect(await col('players').countDocuments()).toBe(0);
  const rows = await col('transactions').find({}).toArray();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ type: 'other', amount: 150, metadata: { needsReview: true } });
  await expect(browser(payload)).rejects.toThrow(/already been used/);
});
