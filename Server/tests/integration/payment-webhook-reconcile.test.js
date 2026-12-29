/**
 * Razorpay webhook reconciliation.
 *
 * `reconcileWebhook` could not complete for its entire existence, and failed in
 * three independent ways at once:
 *
 *   1. it loaded competitions through `findActive()` — which is `.lean()`, like
 *      every BaseRepository read — and then called `competition.save()` on the
 *      result, so every delivery ended in a TypeError and a 500;
 *   2. the Transaction it wrote used `source: 'razorpay'` and
 *      `type: <the event name>`, neither of which is in those fields' enums, and
 *      omitted the required `competition` — so even with (1) fixed it would have
 *      thrown a ValidationError;
 *   3. it stored Razorpay's `amount` unconverted, in paise, beside figures the
 *      rest of the app records in rupees.
 *
 * A webhook is the reconciliation path — it is what corrects the record when the
 * browser never came back from checkout — so a coach could pay, close the tab,
 * and stay unregistered with nothing anywhere reporting a problem.
 */

const crypto = require('crypto');

const mockOrders = new Map();
jest.mock('razorpay', () => jest.fn().mockImplementation(() => ({
  orders: { fetch: async (id) => mockOrders.get(id) || { id, notes: [] } },
})));

const mongoose = require('mongoose');

const PaymentService = require('../../src/services/payment/payment.service');
const CompetitionRepository = require('../../src/repositories/competition.repository');
const TransactionRepository = require('../../src/repositories/transaction.repository');

const Competition = require('../../src/models/Competition');
const Team = require('../../src/models/Team');
const Coach = require('../../src/models/Coach');
const Transaction = require('../../src/models/Transaction');

const noopLogger = { debug() {}, info() {}, warn() {}, error() {} };

const WEBHOOK_SECRET = 'test-razorpay-secret';
const ORDER_ID = 'order_TESTWEBHOOK01';

const config = {
  get: (path) => ({ 'razorpay.keySecret': WEBHOOK_SECRET, 'razorpay.keyId': 'rzp_test_webhook' }[path]),
};

/** Razorpay reports amounts in paise. */
const capturedEvent = (orderId, paise) => ({
  event: 'payment.captured',
  payload: { payment: { entity: { id: 'pay_TEST01', order_id: orderId, amount: paise } } },
});

const failedEvent = (orderId) => ({
  event: 'payment.failed',
  payload: { payment: { entity: { id: 'pay_TEST02', order_id: orderId, amount: 250000 } } },
});

const sign = (body) =>
  crypto.createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');

let paymentService;
let competitionId;
let teamId;
let coachId;

beforeEach(async () => {
  paymentService = new PaymentService(
    config,
    noopLogger,
    new TransactionRepository(noopLogger),
    new CompetitionRepository(noopLogger)
  );

  const coach = await Coach.create({
    firstName: 'Webhook', lastName: 'Coach',
    email: 'webhook-coach@example.com',
    password: 'CoachSecret1',
  });
  coachId = coach._id;

  const team = await Team.create({ name: 'Webhook Team', coach: coach._id });
  teamId = team._id;

  const competition = await Competition.create({
    name: 'Webhook Meet',
    level: 'state',
    place: 'Pune',
    year: 2026,
    startDate: new Date('2026-01-01'),
    endDate: new Date('2026-01-03'),
    playerFee: 500,
    competitionTypes: ['competition_1'],
    registeredTeams: [{
      team: team._id,
      coach: coach._id,
      // Five athletes at 500 each: the 250000 paise the events below carry.
      players: Array.from({ length: 5 }, () => ({
        player: new mongoose.Types.ObjectId(), ageGroup: 'Under14', gender: 'Male',
      })),
      isSubmitted: false,
      paymentStatus: 'pending',
      paymentOrders: [{ orderId: ORDER_ID }],
    }],
  });
  competitionId = competition._id;
});

/** Post a signed webhook the way the controller does. */
const deliver = (payload) => {
  const raw = JSON.stringify(payload);
  return paymentService.reconcileWebhook(raw, sign(raw), payload);
};

const registration = async () => (await Competition.findById(competitionId).lean()).registeredTeams[0];

describe('reconcileWebhook', () => {
  test('a captured payment marks the registration paid', async () => {
    const result = await deliver(capturedEvent(ORDER_ID, 250000));

    expect(result.processed).toBe(true);

    const competition = await Competition.findById(competitionId).lean();
    const registration = competition.registeredTeams[0];

    expect(registration.paymentStatus).toBe('completed');
    expect(registration.paymentGateway).toBe('razorpay');
    expect(registration.paymentId).toBe('pay_TEST01');
    expect(registration.paymentVerifiedAt).toBeInstanceOf(Date);
  });

  test('the amount is stored in rupees, not the paise Razorpay sends', async () => {
    await deliver(capturedEvent(ORDER_ID, 250000));

    const competition = await Competition.findById(competitionId).lean();
    expect(competition.registeredTeams[0].paymentAmount).toBe(2500);

    const transaction = await Transaction.findOne({ competition: competitionId }).lean();
    expect(transaction.amount).toBe(2500);
  });

  test('the Transaction it writes satisfies the schema', async () => {
    await deliver(capturedEvent(ORDER_ID, 250000));

    const transaction = await Transaction.findOne({ competition: competitionId }).lean();

    // Every one of these was wrong or missing before: `source` and `type` were
    // outside their enums and `competition` was absent, so the create threw.
    expect(transaction).toBeTruthy();
    expect(transaction.source).toBe('coach');
    expect(transaction.type).toBe('team_submission');
    expect(String(transaction.competition)).toBe(String(competitionId));
    expect(String(transaction.team)).toBe(String(teamId));
    expect(String(transaction.coach)).toBe(String(coachId));
    expect(transaction.paymentStatus).toBe('completed');
    expect(transaction.metadata.razorpay_order_id).toBe(ORDER_ID);
    expect(transaction.metadata.razorpay_event).toBe('payment.captured');
  });

  test('a failed payment marks the registration failed and pays nothing in', async () => {
    const result = await deliver(failedEvent(ORDER_ID));

    expect(result.processed).toBe(true);

    const competition = await Competition.findById(competitionId).lean();
    const registration = competition.registeredTeams[0];

    expect(registration.paymentStatus).toBe('failed');
    // A failure must not stamp verification, a payment id or an amount onto the
    // registration. None of the three has a schema default, so an untouched
    // field is absent rather than null.
    expect(registration.paymentVerifiedAt).toBeUndefined();
    expect(registration.paymentId).toBeUndefined();
    expect(registration.paymentAmount).toBeUndefined();
  });

  test('a captured payment submits the team and marks its players paid', async () => {
    await deliver(capturedEvent(ORDER_ID, 250000));

    const entry = await registration();
    expect(entry.isSubmitted).toBe(true);
    expect(entry.paymentOrderId).toBe(ORDER_ID);
    expect(entry.paidEntries).toHaveLength(5);
  });

  test('an earlier order still finds its team after a newer one was created', async () => {
    await new CompetitionRepository(noopLogger).addPaymentOrder(competitionId, teamId, { orderId: 'order_NEWER' });

    await deliver(capturedEvent(ORDER_ID, 250000));

    expect((await registration()).isSubmitted).toBe(true);
  });

  test('a late failure never undoes a paid team', async () => {
    await deliver(capturedEvent(ORDER_ID, 250000));
    await deliver(failedEvent(ORDER_ID));

    expect((await registration()).paymentStatus).toBe('completed');
  });

  test('a payment first reported failed and then captured ends completed', async () => {
    const failed = failedEvent(ORDER_ID);
    failed.payload.payment.entity.id = 'pay_TEST01';
    await deliver(failed);
    await deliver(capturedEvent(ORDER_ID, 250000));

    expect((await registration()).paymentStatus).toBe('completed');
    const transactions = await Transaction.find({ competition: competitionId }).lean();
    expect(transactions).toHaveLength(1);
    expect(transactions[0].paymentStatus).toBe('completed');
  });

  test('an amount the squad does not owe is recorded for review, not submitted', async () => {
    await deliver(capturedEvent(ORDER_ID, 100000));

    const entry = await registration();
    expect(entry.isSubmitted).toBe(false);
    expect(entry.paymentStatus).toBe('pending');
    const transaction = await Transaction.findOne({ competition: competitionId }).lean();
    expect(transaction).toMatchObject({ amount: 1000, type: 'other', metadata: { needsReview: true } });
  });

  test('a second payment for a submitted team is recorded for review', async () => {
    await deliver(capturedEvent(ORDER_ID, 250000));
    const again = capturedEvent(ORDER_ID, 250000);
    again.payload.payment.entity.id = 'pay_SECOND';
    await deliver(again);

    expect((await registration()).paymentId).toBe('pay_TEST01');
    const second = await Transaction.findOne({ 'metadata.razorpay_payment_id': 'pay_SECOND' }).lean();
    expect(second.metadata.needsReview).toBe(true);
  });

  test('a redelivery does not submit again a team reopened since', async () => {
    await deliver(capturedEvent(ORDER_ID, 250000));
    await Competition.updateOne({ _id: competitionId }, { 'registeredTeams.0.isSubmitted': false });
    await deliver(capturedEvent(ORDER_ID, 250000));

    expect((await registration()).isSubmitted).toBe(false);
  });

  test('a delivery that failed to record its Transaction is completed by the retry', async () => {
    const create = jest.spyOn(TransactionRepository.prototype, 'create').mockRejectedValueOnce(new Error('db down'));
    await expect(deliver(capturedEvent(ORDER_ID, 250000))).rejects.toThrow('db down');
    create.mockRestore();

    await deliver(capturedEvent(ORDER_ID, 250000));
    expect(await Transaction.countDocuments({ competition: competitionId })).toBe(1);
  });

  test('migration 019 turns a stored paise amount into rupees, once', async () => {
    const { up } = require('../../src/migrations/019_payment_amount_in_rupees');
    await deliver(capturedEvent(ORDER_ID, 250000));
    await Competition.updateOne({ _id: competitionId }, { 'registeredTeams.0.paymentAmount': 250000 });

    await up();
    await up();

    expect((await registration()).paymentAmount).toBe(2500);
  });

  test('money for a team withdrawn while paying is recorded for review, once', async () => {
    mockOrders.set(ORDER_ID, { id: ORDER_ID, notes: { competitionId: String(competitionId), coachId: String(coachId), teamId: String(teamId) } });
    await new CompetitionRepository(noopLogger).removeTeam(competitionId, teamId);

    expect((await deliver(capturedEvent(ORDER_ID, 250000))).processed).toBe(true);
    await deliver(capturedEvent(ORDER_ID, 250000));

    const rows = await Transaction.find({ competition: competitionId }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 2500, type: 'other', paymentStatus: 'completed', metadata: { needsReview: true } });
    expect(String(rows[0].team)).toBe(String(teamId));
  });

  test("money for another system's order is left alone", async () => {
    mockOrders.set('order_ELSEWHERE', { notes: { competitionId: String(new mongoose.Types.ObjectId()), coachId: String(coachId), teamId: String(teamId) } });

    expect((await deliver(capturedEvent('order_ELSEWHERE', 250000))).processed).toBe(false);
    expect(await Transaction.countDocuments({})).toBe(0);
  });

  test('of two payments confirmed at the same moment, one pays and the other is recorded for review', async () => {
    const second = capturedEvent(ORDER_ID, 250000);
    second.payload.payment.entity.id = 'pay_SECOND';
    // Both read the entry before either writes.
    const find = CompetitionRepository.prototype.findOne;
    let waiting = [];
    const spy = jest.spyOn(CompetitionRepository.prototype, 'findOne').mockImplementation(async function both(...args) {
      const found = await find.apply(this, args);
      await new Promise((resolve) => {
        waiting.push(resolve);
        if (waiting.length === 2) waiting.forEach((go) => go());
      });
      return found;
    });
    try {
      await Promise.all([deliver(capturedEvent(ORDER_ID, 250000)), deliver(second)]);
    } finally {
      spy.mockRestore();
    }

    const rows = await Transaction.find({ competition: competitionId }).lean();
    expect(rows.map((r) => r.type).sort()).toEqual(['other', 'team_submission']);
    const used = rows.find((r) => r.type === 'team_submission');
    expect((await registration()).paymentId).toBe(used.metadata.razorpay_payment_id);
  });

  test('an unknown order id is reported, not thrown', async () => {
    const result = await deliver(capturedEvent('order_NOSUCHORDER', 250000));

    expect(result.processed).toBe(false);
    expect(result.message).toBe('No matching order found');
  });

  test('an unrecognised event is ignored without touching the registration', async () => {
    const result = await deliver({
      event: 'payment.authorized',
      payload: { payment: { entity: { id: 'pay_X', order_id: ORDER_ID, amount: 250000 } } },
    });

    expect(result.processed).toBe(false);

    const competition = await Competition.findById(competitionId).lean();
    expect(competition.registeredTeams[0].paymentStatus).toBe('pending');
  });

  test('a bad signature is rejected before anything is read or written', async () => {
    const payload = capturedEvent(ORDER_ID, 250000);
    const raw = JSON.stringify(payload);

    await expect(
      paymentService.reconcileWebhook(raw, sign('a different body'), payload)
    ).rejects.toThrow(/signature/i);

    const competition = await Competition.findById(competitionId).lean();
    expect(competition.registeredTeams[0].paymentStatus).toBe('pending');
  });

  test('it updates only the registration that placed the order', async () => {
    // A second squad on the same competition document, mid-checkout.
    const otherCoach = await Coach.create({
      firstName: 'Other', lastName: 'Coach',
      email: 'other-webhook-coach@example.com',
      password: 'CoachSecret1',
    });
    const otherTeam = await Team.create({ name: 'Other Team', coach: otherCoach._id });

    await Competition.updateOne(
      { _id: competitionId },
      {
        $push: {
          registeredTeams: {
            team: otherTeam._id,
            coach: otherCoach._id,
            players: [],
            isSubmitted: false,
            paymentStatus: 'pending',
            paymentOrders: [{ orderId: 'order_SOMEONEELSE' }],
          },
        },
      }
    );

    await deliver(capturedEvent(ORDER_ID, 250000));

    const competition = await Competition.findById(competitionId).lean();
    const mine = competition.registeredTeams.find((rt) => String(rt.team) === String(teamId));
    const theirs = competition.registeredTeams.find((rt) => String(rt.team) === String(otherTeam._id));

    expect(mine.paymentStatus).toBe('completed');
    // The whole-array rewrite this replaced would have carried a stale copy of
    // the neighbouring squad back over the top of it.
    expect(theirs.paymentStatus).toBe('pending');
  });

  test('a redelivered webhook for the same payment does not create a second Transaction', async () => {
    // Razorpay retries a delivery until it gets a 200. Both deliveries carry
    // the identical event, so this simulates a genuine redelivery rather than
    // two different payments.
    const event = capturedEvent(ORDER_ID, 250000);

    const first = await deliver(event);
    const second = await deliver(event);

    expect(first.processed).toBe(true);
    expect(second.processed).toBe(true);

    const transactions = await Transaction.find({ competition: competitionId }).lean();
    expect(transactions).toHaveLength(1);
    expect(transactions[0].metadata.razorpay_payment_id).toBe('pay_TEST01');
  });
});
