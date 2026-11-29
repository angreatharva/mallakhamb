/**
 * The durable email count and the shared "Gmail limit reached" flag
 * (docs/participation-certificates-plan.md §2A.5 "Prerequisite found", §5.5).
 *
 * - the count survives a new EmailService (a restart, a deploy, a failover);
 * - two instances (two VMs) share the count and the 429 flag;
 * - the TTL and the indexes exist; the split by kind is right;
 * - reservations never overshoot, even all at once;
 * - a database that hangs or fails never stops an email.
 */
const EmailService = require('../../src/services/email/email.service');
const EmailLedger = require('../../src/services/email/email-ledger');
const EmailSendLog = require('../../src/models/EmailSendLog');
const EmailSettings = require('../../src/models/EmailSettings');

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const config = {
  get: (key) => ({
    'email.provider': 'nodemailer',
    'email.nodemailer': { host: 'smtp.example.com', port: 587, secure: false, user: 'u', password: 'p' },
  }[key]),
};

/** One "VM": its own EmailService, its own cache, the same database. */
function vm(send = async () => ({ success: true, messageId: 'm' })) {
  const service = new EmailService(config, logger);
  service.provider = { sendEmail: jest.fn(send) };
  service.sleep = () => Promise.resolve();
  return service;
}
const MAIL = { to: 'a@example.com', subject: 's', text: 't', html: '<p>t</p>' };

afterEach(() => jest.restoreAllMocks());

describe('the count is durable and shared', () => {
  it('survives a new EmailService instance', async () => {
    const first = vm();
    await first.sendOTP('a@example.com', { otp: '123456', userName: 'A', expiryMinutes: 10 });
    await first.sendPasswordReset('a@example.com', { userName: 'A' });
    await first.ledger.flush();

    const afterRestart = vm();
    expect(await afterRestart.getQuotaStatus()).toMatchObject({
      sentLast24h: 2, byKind: { password_reset: 1, password_changed: 1 },
    });
  });

  it('two instances add to one count, and the split is by kind', async () => {
    const a = vm();
    const b = vm();
    await a.sendNotification('x@example.com', { userName: 'X', title: 't', message: 'm' }, { kind: 'player_id' });
    await b.sendNotification('y@example.com', { userName: 'Y', title: 't', message: 'm' }, { kind: 'player_id' });
    await b.sendNotification('z@example.com', { userName: 'Z', title: 't', message: 'm' }, { kind: 'qualifiers' });
    await b.sendEmail(MAIL); // no kind → other
    await Promise.all([a.ledger.flush(), b.ledger.flush()]);
    for (const s of [a, b]) {
      expect(await s.getQuotaStatus()).toMatchObject({
        sentLast24h: 4, byKind: { player_id: 2, qualifiers: 1, other: 1 }, available: 496, availableForBulk: 396,
      });
    }
  });

  it('a 429 seen by one instance pauses the other (after its cache, or a fresh read)', async () => {
    const a = vm(async () => { throw Object.assign(new Error('429 limit'), { status: 429 }); });
    const b = vm();
    await expect(a.sendEmail(MAIL)).rejects.toMatchObject({ code: 'EMAIL_QUOTA_EXHAUSTED' });
    await a.ledger.flush(); // the flag write is fire-and-forget

    const stored = await EmailSettings.findById('main').lean();
    expect(stored.quotaExhaustedUntil.getTime()).toBeGreaterThan(Date.now() + 23 * 3600e3);
    // b has not read the settings yet, so it reads them now and holds.
    await expect(b.sendEmail(MAIL)).rejects.toMatchObject({ code: 'EMAIL_QUOTA_EXHAUSTED' });
    expect(b.provider.sendEmail).not.toHaveBeenCalled();
    expect((await b.getQuotaStatus()).exhausted).toBe(true);

    await a.ledger.flush();
    await b.ledger.flush();
    expect(await EmailSendLog.countDocuments({ outcome: 'refused_quota' })).toBe(2);
    expect((await b.getQuotaStatus()).sentLast24h).toBe(0);
  });

  it('reads the settings through a cache, not once per send', async () => {
    const s = vm();
    const spy = jest.spyOn(EmailSettings, 'findById');
    for (let i = 0; i < 5; i += 1) await s.sendEmail(MAIL);
    expect(spy).toHaveBeenCalledTimes(1);
    await s.ledger.flush();
  });

  it('the limit and the reserve come from the settings document', async () => {
    await EmailSettings.updateOne({ _id: 'main' }, { $set: { dailyLimit: 300, reserve: 50 } }, { upsert: true });
    const s = vm();
    expect(await s.getQuotaStatus()).toMatchObject({ dailyLimit: 300, reserve: 50, available: 300, availableForBulk: 250 });
  });

  it('says when sends free up', async () => {
    const t = Date.now() - 20 * 3600e3;
    await EmailSendLog.insertMany([
      { at: new Date(t), kind: 'other', account: 'main', outcome: 'sent' },
      { at: new Date(t + 60e3), kind: 'other', account: 'main', outcome: 'sent' },
    ]);
    const status = await vm().getQuotaStatus();
    expect(status.freesUp[0].count).toBe(2);
    expect(Date.parse(status.freesUp[0].at)).toBe(t + 24 * 3600e3);
  });
});

describe('schema', () => {
  it('has the 48 h TTL on `at` and the counting indexes', async () => {
    await EmailSendLog.createIndexes();
    const indexes = await EmailSendLog.collection.indexes();
    const ttl = indexes.find((i) => i.key.at === 1 && Object.keys(i.key).length === 1);
    expect(ttl.expireAfterSeconds).toBe(48 * 3600);
    expect(indexes.some((i) => i.key.kind === 1 && i.key.at === 1)).toBe(true);
    expect(indexes.some((i) => i.key.account === 1 && i.key.outcome === 1 && i.key.at === 1)).toBe(true);
  });
});

describe('reservation (ready for the certificates desk)', () => {
  it('never overshoots dailyLimit - reserve, even with many reservers at once', async () => {
    await EmailSettings.updateOne({ _id: 'main' }, { $set: { dailyLimit: 60, reserve: 10 } }, { upsert: true });
    await EmailSendLog.insertMany(Array.from({ length: 5 }, () => ({ at: new Date(), kind: 'password_reset', account: 'main', outcome: 'sent' })));
    const ledgers = Array.from({ length: 8 }, () => new EmailLedger({ logger }));
    const results = await Promise.all(ledgers.map((l) => l.reserve({ n: 12 })));
    const granted = results.reduce((sum, r) => sum + r.granted, 0);
    expect(granted).toBe(45); // 60 - 10 - 5 already sent
    expect(await EmailSendLog.countDocuments({ outcome: 'reserved' })).toBe(45);

    // A reserved slot becomes `sent` when used; a released one disappears.
    const [first] = results.filter((r) => r.granted);
    const s = vm();
    await s.sendEmail({ ...MAIL, kind: 'certificates', reservationId: first.ids[0] });
    await s.ledger.flush();
    expect((await EmailSendLog.findById(first.ids[0]).lean()).outcome).toBe('sent');
    await ledgers[0].release(first.ids.slice(1));
    expect(await EmailSendLog.countDocuments({ outcome: 'reserved' })).toBe(45 - first.ids.length);
  });

  it('grants nothing while the Gmail limit flag is up', async () => {
    await EmailSettings.updateOne({ _id: 'main' }, { $set: { quotaExhaustedUntil: new Date(Date.now() + 3600e3) } }, { upsert: true });
    expect(await new EmailLedger({ logger }).reserve({ n: 3 })).toEqual({ granted: 0, ids: [] });
  });
});

describe('a database problem never stops an email', () => {
  it('a hung database: the reset email still goes, within the timeout', async () => {
    const s = vm();
    s.ledger.timeoutMs = 200;
    const never = () => ({ lean: () => new Promise(() => {}) });
    jest.spyOn(EmailSettings, 'findById').mockImplementation(never);
    jest.spyOn(EmailSendLog, 'create').mockImplementation(() => new Promise(() => {}));
    const started = Date.now();
    await expect(s.sendOTP('a@example.com', { otp: '123456', userName: 'A', expiryMinutes: 10 })).resolves.toMatchObject({ success: true });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(s.provider.sendEmail).toHaveBeenCalledTimes(1);
    await s.ledger.flush();
  });

  it('a failing database: the email goes, and the status says it does not know the count', async () => {
    const s = vm();
    jest.spyOn(EmailSettings, 'findById').mockImplementation(() => ({ lean: () => Promise.reject(new Error('db down')) }));
    jest.spyOn(EmailSendLog, 'create').mockRejectedValue(new Error('db down'));
    jest.spyOn(EmailSendLog, 'aggregate').mockRejectedValue(new Error('db down'));
    await expect(s.sendOTP('a@example.com', { otp: '123456', userName: 'A', expiryMinutes: 10 })).resolves.toMatchObject({ success: true });
    await s.ledger.flush();
    const status = await s.getQuotaStatus();
    expect(status).toMatchObject({ degraded: true, sentLast24h: null, dailyLimit: 500 });
  });

  it('with no database connection at all, sending still works', async () => {
    const s = vm();
    s.ledger.isDbReady = () => false;
    await expect(s.sendEmail(MAIL)).resolves.toMatchObject({ success: true });
    expect((await s.getQuotaStatus()).degraded).toBe(true);
  });
});
