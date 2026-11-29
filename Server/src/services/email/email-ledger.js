/**
 * The durable side of EmailService: the shared 24 h send count, the shared
 * "Gmail limit reached" flag and the settings (plan §2A.5, §5.5).
 *
 * Everything lives in MongoDB (EmailSendLog, EmailSettings), so a restart, a
 * deploy or a VM failover keeps the numbers, and both VMs and Render read the
 * same ones.
 *
 * THE ONE RULE: a database problem must never stop an email, above all a
 * password-reset code. Every call here is bounded by a short timeout, never
 * throws to the send path, and answers "don't know" (null / defaults) when the
 * database cannot. The only exception is reserve(), which is for bulk sends and
 * refuses (grants nothing) when it cannot count.
 *
 * @module services/email/email-ledger
 */

const mongoose = require('mongoose');
const EmailSendLog = require('../../models/EmailSendLog');
const EmailSettings = require('../../models/EmailSettings');

const DAY_MS = 24 * 60 * 60 * 1000;
const SETTINGS_CACHE_MS = 30 * 1000;
const DB_TIMEOUT_MS = 2000;
const LEASE_MS = 5000;
const COUNTED = ['sent', 'reserved'];

/** Resolve within `ms` or reject: a hung database must not hang a send. */
function within(promise, ms = DB_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`email ledger: no answer in ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

const dbReady = () => mongoose.connection.readyState === 1;

class EmailLedger {
  /**
   * @param {{ logger?: Object, account?: 'main'|'bulk', cacheMs?: number, timeoutMs?: number }} [options]
   */
  constructor({ logger = null, account = 'main', cacheMs = SETTINGS_CACHE_MS, timeoutMs = DB_TIMEOUT_MS } = {}) {
    this.logger = logger;
    this.account = account;
    this.cacheMs = cacheMs;
    this.timeoutMs = timeoutMs;
    this._settings = null; // { at, value }
    this._pending = new Set();
    // Overridable so a test can play "no database connection".
    this.isDbReady = dbReady;
  }

  _warn(message, error) {
    this.logger?.warn?.(message, { error: error?.message });
  }

  // ─── Rows ───────────────────────────────────────────────────────────────

  /**
   * Record one attempt. Fire-and-forget for callers: returns a promise that
   * never rejects; `flush()` waits for every one still in flight (tests).
   * @param {{kind?: string, outcome: string, competition?: *, reservationId?: *}} row
   * @returns {Promise<void>}
   */
  record({ kind = 'other', outcome, competition = null, reservationId = null }) {
    const job = (async () => {
      if (!this.isDbReady()) return;
      try {
        if (reservationId) {
          await within(EmailSendLog.updateOne({ _id: reservationId }, { $set: { outcome, at: new Date() } }), this.timeoutMs);
        } else {
          await within(EmailSendLog.create({
            at: new Date(), kind: EmailSendLog.KINDS.includes(kind) ? kind : 'other', account: this.account, competition, outcome,
          }), this.timeoutMs);
        }
      } catch (error) {
        this._warn('Email send could not be logged (the email itself is unaffected)', error);
      }
    })();
    this._pending.add(job);
    job.finally(() => this._pending.delete(job));
    return job;
  }

  /** Wait for every record() still in flight. */
  async flush() {
    await Promise.all([...this._pending]);
  }

  // ─── Settings and the shared flag ───────────────────────────────────────

  /**
   * The settings, cached for ~30 s so a send is not a database round-trip.
   * Defaults when the database cannot answer.
   * @param {{fresh?: boolean}} [options]
   */
  async settings({ fresh = false } = {}) {
    const now = Date.now();
    if (!fresh && this._settings && now - this._settings.at < this.cacheMs) return this._settings.value;
    let value = this._settings?.value || { ...EmailSettings.DEFAULTS, quotaExhaustedUntil: null, fromDb: false };
    if (this.isDbReady()) {
      try {
        const doc = await within(EmailSettings.findById(this.account).lean(), this.timeoutMs);
        value = {
          dailyLimit: doc?.dailyLimit ?? EmailSettings.DEFAULTS.dailyLimit,
          reserve: doc?.reserve ?? EmailSettings.DEFAULTS.reserve,
          quotaExhaustedUntil: doc?.quotaExhaustedUntil || null,
          updatedAt: doc?.updatedAt || null,
          fromDb: true,
        };
      } catch (error) {
        this._warn('Email settings could not be read; using the last known values', error);
      }
    }
    this._settings = { at: now, value };
    return value;
  }

  /**
   * Gmail refused: raise the shared flag. Only ever moves it later ($max), so
   * two VMs reporting at once keep the later time. Updates the cache at once.
   * @param {Date} until
   */
  markQuotaExhausted(until) {
    const job = this._markQuotaExhausted(until);
    this._pending.add(job);
    job.finally(() => this._pending.delete(job));
    return job;
  }

  async _markQuotaExhausted(until) {
    const cached = this._settings?.value || { ...EmailSettings.DEFAULTS, fromDb: false };
    const current = cached.quotaExhaustedUntil ? new Date(cached.quotaExhaustedUntil) : null;
    this._settings = { at: Date.now(), value: { ...cached, quotaExhaustedUntil: current && current > until ? current : until } };
    if (!this.isDbReady()) return;
    try {
      await within(EmailSettings.updateOne({ _id: this.account }, { $max: { quotaExhaustedUntil: until } }, { upsert: true }), this.timeoutMs);
    } catch (error) {
      this._warn('Gmail limit flag could not be saved; this process still honours it', error);
    }
  }

  /**
   * Change the limit and the reserve (Super Admin).
   * @returns {Promise<{dailyLimit: number, reserve: number}>} the values before
   */
  async updateSettings({ dailyLimit, reserve }, actorId = null) {
    const before = await this.settings({ fresh: true });
    await EmailSettings.updateOne(
      { _id: this.account },
      { $set: { dailyLimit, reserve, updatedAt: new Date(), updatedBy: actorId ? String(actorId) : null } },
      { upsert: true, runValidators: true }
    );
    await this.settings({ fresh: true });
    return { dailyLimit: before.dailyLimit, reserve: before.reserve };
  }

  // ─── Counting ───────────────────────────────────────────────────────────

  /**
   * The rolling-24 h picture for the banner and the certificates desk.
   * `sentLast24h` is null when the database cannot answer.
   */
  async status(now = new Date()) {
    const settings = await this.settings();
    const until = settings.quotaExhaustedUntil && new Date(settings.quotaExhaustedUntil) > now ? new Date(settings.quotaExhaustedUntil) : null;
    const base = {
      account: this.account,
      dailyLimit: settings.dailyLimit,
      reserve: settings.reserve,
      exhausted: !!until,
      quotaExhaustedUntil: until ? until.toISOString() : null,
      sentLast24h: null,
      reserved: 0,
      available: null,
      availableForBulk: null,
      byKind: {},
      freesUp: [],
    };
    if (!this.isDbReady()) return { ...base, degraded: true };
    try {
      const since = new Date(now.getTime() - DAY_MS);
      const rows = await within(EmailSendLog.aggregate([
        { $match: { account: this.account, outcome: { $in: COUNTED }, at: { $gt: since } } },
        { $group: { _id: { kind: '$kind', outcome: '$outcome' }, n: { $sum: 1 } } },
      ]), this.timeoutMs);
      let sent = 0;
      let reserved = 0;
      const byKind = {};
      for (const r of rows) {
        if (r._id.outcome === 'sent') {
          sent += r.n;
          byKind[r._id.kind] = (byKind[r._id.kind] || 0) + r.n;
        } else {
          reserved += r.n;
        }
      }
      const used = sent + reserved;
      return {
        ...base,
        sentLast24h: sent,
        reserved,
        available: Math.max(settings.dailyLimit - used, 0),
        availableForBulk: Math.max(settings.dailyLimit - settings.reserve - used, 0),
        byKind,
        freesUp: await this._freesUp(since),
      };
    } catch (error) {
      this._warn('Email count could not be read', error);
      return { ...base, degraded: true };
    }
  }

  /**
   * When the oldest sends leave the window: per hour, "+N at HH:MM" where the
   * time is the first send of that hour leaving. Next 6 hours that free any.
   */
  async _freesUp(since) {
    const rows = await within(EmailSendLog.aggregate([
      { $match: { account: this.account, outcome: { $in: COUNTED }, at: { $gt: since } } },
      { $group: { _id: { $dateTrunc: { date: '$at', unit: 'hour' } }, n: { $sum: 1 }, first: { $min: '$at' } } },
      { $sort: { _id: 1 } },
      { $limit: 6 },
    ]), this.timeoutMs);
    return rows.map((r) => ({ at: new Date(new Date(r.first).getTime() + DAY_MS).toISOString(), count: r.n }));
  }

  /** `sent` + `reserved` rows in the window. Throws if the database cannot answer. */
  async _used(now = new Date()) {
    return within(EmailSendLog.countDocuments({
      account: this.account, outcome: { $in: COUNTED }, at: { $gt: new Date(now.getTime() - DAY_MS) },
    }), this.timeoutMs);
  }

  // ─── Reservation (for the certificates desk, plan §2A.5) ────────────────

  /**
   * Reserve up to `n` sends within `dailyLimit - reserve` (or `cap`), atomically
   * against every other reservation on any process: a short lease on the
   * settings document serialises reservers; under it we count, insert the
   * `reserved` rows, count again and roll back anything over the cap.
   *
   * Password resets do not reserve: they may use the reserve this leaves.
   *
   * @param {{n: number, kind?: string, competition?: *, cap?: number}} p
   * @returns {Promise<{granted: number, ids: string[]}>} nothing granted when
   *   the database cannot count, the flag is up, or the lease stays busy
   */
  async reserve({ n, kind = 'certificates', competition = null, cap = null }) {
    const want = Math.max(Math.floor(Number(n) || 0), 0);
    if (!want || !this.isDbReady()) return { granted: 0, ids: [] };
    const settings = await this.settings({ fresh: true });
    if (settings.quotaExhaustedUntil && new Date(settings.quotaExhaustedUntil) > new Date()) return { granted: 0, ids: [] };
    const limit = cap ?? Math.max(settings.dailyLimit - settings.reserve, 0);

    const lease = await this._acquireLease();
    if (!lease) return { granted: 0, ids: [] };
    try {
      const room = Math.max(limit - await this._used(), 0);
      const take = Math.min(want, room);
      if (!take) return { granted: 0, ids: [] };
      const now = new Date();
      const docs = await EmailSendLog.insertMany(Array.from({ length: take }, () => ({
        at: now, kind, account: this.account, competition, outcome: 'reserved',
      })));
      const ids = docs.map((d) => d._id);
      // Belt and braces: if anything slipped past the lease, give back the excess.
      const over = Math.max(await this._used() - limit, 0);
      if (over > 0) {
        const back = ids.splice(ids.length - Math.min(over, ids.length));
        await EmailSendLog.deleteMany({ _id: { $in: back } });
      }
      return { granted: ids.length, ids: ids.map(String) };
    } catch (error) {
      this._warn('Email reservation failed; nothing reserved', error);
      return { granted: 0, ids: [] };
    } finally {
      await this._releaseLease(lease);
    }
  }

  /** Give back reserved slots that will not be used. */
  async release(ids = []) {
    if (!ids.length || !this.isDbReady()) return;
    await EmailSendLog.deleteMany({ _id: { $in: ids }, outcome: 'reserved' });
  }

  async _acquireLease(maxWaitMs = 5000) {
    const token = new mongoose.Types.ObjectId().toString();
    const deadline = Date.now() + maxWaitMs;
    await EmailSettings.updateOne({ _id: this.account }, { $setOnInsert: { ...EmailSettings.DEFAULTS } }, { upsert: true }).catch(() => {});
    while (Date.now() < deadline) {
      const now = new Date();
      const got = await EmailSettings.findOneAndUpdate(
        { _id: this.account, $or: [{ reservingUntil: null }, { reservingUntil: { $lte: now } }] },
        { $set: { reservingUntil: new Date(now.getTime() + LEASE_MS), reservingBy: token } },
        { new: true }
      ).lean();
      if (got) return token;
      await new Promise((r) => setTimeout(r, 20 + Math.floor(Math.random() * 40)));
    }
    return null;
  }

  async _releaseLease(token) {
    await EmailSettings.updateOne({ _id: this.account, reservingBy: token }, { $set: { reservingUntil: null, reservingBy: null } })
      .catch(() => {});
  }
}

module.exports = EmailLedger;
module.exports.DAY_MS = DAY_MS;
module.exports.SETTINGS_CACHE_MS = SETTINGS_CACHE_MS;
