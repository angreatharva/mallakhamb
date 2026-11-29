/**
 * Password Help Desk (docs/participation-certificates-plan.md, Part B).
 *
 * When Gmail's daily limit runs out on a meet day, reset codes stop arriving
 * and people are locked out. The desk lets a Super Admin, or an Admin for the
 * accounts of the meets they run, read the codes, make a new one without
 * email, set a temporary password, or correct an email address.
 *
 * WHO MAY ACT ON WHOM is decided here, on the server, for every call:
 *
 *   | Account     | Super Admin | Admin                                    |
 *   |-------------|-------------|------------------------------------------|
 *   | Player      | yes         | entered in a meet the Admin runs         |
 *   | Coach       | yes         | with a team in a meet the Admin runs     |
 *   | Judge       | yes         | seated on a panel of a meet the Admin runs |
 *   | Admin       | yes         | no                                       |
 *   | Super Admin | no          | no                                       |
 *
 * "Meets the Admin runs" is `Admin.competitions` — the same list every other
 * admin check reads (utils/security/competition-access.util), re-read from the
 * database on each call so a removal takes effect at once.
 *
 * Every code shown, new code, temporary password and email change is written
 * to the Super Admin History. A code is shown in the list without a reason
 * (owner, 2026-11-29); the record is written the first time each admin is
 * shown each code, not on every 15-second refresh. An admin is shown at most
 * REVEALS_PER_HOUR new codes an hour; past that the list hides further codes.
 *
 * @module services/auth/password-helpdesk.service
 */

const mongoose = require('mongoose');
const { ValidationError, NotFoundError, AuthorizationError, BusinessRuleError } = require('../../errors');
const { SUPERADMIN_ROLES } = require('../../utils/security/competition-access.util');
const { normalizeEmail } = require('../../utils/validation/sanitization.util');
const { nameOf, loginOf } = require('./password-reset-log.service');
const { requireReason } = require('../superadmin/correction.service');

const REVEALS_PER_HOUR = 30;
const LIST_WINDOW_MS = 24 * 60 * 60 * 1000;
const LIST_LIMIT = 200;
const ACCOUNT_TYPES = ['player', 'coach', 'judge', 'admin'];
const EMAIL_TYPES = ['player', 'coach', 'judge'];
const MODEL = { player: 'Player', coach: 'Coach', judge: 'JudgeAccount', admin: 'Admin' };

const escapeRx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isOwnerRole = (role) => SUPERADMIN_ROLES.includes(String(role || '').toLowerCase());
const str = (v) => (v ? String(v._id || v) : null);
const oidOf = (id) => new mongoose.Types.ObjectId(String(id));

class PasswordHelpdeskService {
  /**
   * @param {Object} deps
   * @param {Object} deps.config
   * @param {Object} deps.logger
   * @param {Object} deps.otpService
   * @param {Object} deps.resetLog            PasswordResetLog
   * @param {Object} deps.correctionService
   * @param {Object} deps.accountsAdminService
   * @param {Object} [deps.emailService]
   */
  constructor({ config, logger, otpService, resetLog, correctionService, accountsAdminService, emailService = null }) {
    this.config = config;
    this.logger = logger;
    this.otp = otpService;
    this.log = resetLog;
    this.corrections = correctionService;
    this.accounts = accountsAdminService;
    this.email = emailService;
  }

  enabled() {
    return this.config?.get?.('features.passwordHelpdesk') !== false;
  }

  _model(type) {
    if (!ACCOUNT_TYPES.includes(type)) throw new ValidationError(`Account type must be one of ${ACCOUNT_TYPES.join(', ')}`);
    return mongoose.model(MODEL[type]);
  }

  // ─── Scope ──────────────────────────────────────────────────────────────

  /**
   * The accounts an Admin may act on, or null for the Super Admin (everyone
   * but the owner's account). Built fresh per call.
   * @param {{id: string, isSuperAdmin: boolean}} actor
   * @returns {Promise<null|{player: Set<string>, coach: Set<string>, judge: Set<string>, admin: Set<string>}>}
   */
  async scopeOf(actor) {
    if (actor.isSuperAdmin) return null;
    const empty = { player: new Set(), coach: new Set(), judge: new Set(), admin: new Set() };
    const admin = await mongoose.model('Admin').findById(actor.id).select('competitions role isActive').lean();
    if (!admin || admin.isActive === false) return empty;
    if (isOwnerRole(admin.role)) return null;

    const meets = await mongoose.model('Competition').find(
      { _id: { $in: admin.competitions || [] }, isDeleted: { $ne: true } },
      { 'registeredTeams.team': 1, 'registeredTeams.coach': 1, 'registeredTeams.players.player': 1 }
    ).lean();
    const meetIds = meets.map((m) => m._id);
    const teamIds = [];
    for (const meet of meets) {
      for (const reg of meet.registeredTeams || []) {
        if (reg.coach) empty.coach.add(str(reg.coach));
        if (reg.team) teamIds.push(reg.team);
        for (const p of reg.players || []) if (p.player) empty.player.add(str(p.player));
      }
    }
    if (teamIds.length) {
      const teams = await mongoose.model('Team').find({ _id: { $in: teamIds } }, { coach: 1, coCoaches: 1 }).lean();
      for (const t of teams) {
        if (t.coach) empty.coach.add(str(t.coach));
        for (const c of t.coCoaches || []) empty.coach.add(str(c));
      }
    }
    if (meetIds.length) {
      const seats = await mongoose.model('Judge').find(
        { competition: { $in: meetIds }, judgeAccount: { $type: 'objectId' } },
        { judgeAccount: 1 }
      ).lean();
      for (const s of seats) empty.judge.add(str(s.judgeAccount));
    }
    return empty;
  }

  /** May the actor see or act on this account? */
  inScope(scope, type, id, role = null) {
    if (scope === null) return !(type === 'admin' && isOwnerRole(role));
    return !!scope[type]?.has(String(id));
  }

  /** Load an account the actor may act on, or refuse. */
  async _loadInScope(actor, type, id) {
    if (!mongoose.isValidObjectId(id)) throw new ValidationError('Invalid account id');
    const doc = await this._model(type).findById(id);
    if (!doc) throw new NotFoundError('Account');
    const scope = await this.scopeOf(actor);
    if (!this.inScope(scope, type, doc._id, doc.role)) {
      throw new AuthorizationError(type === 'admin' && isOwnerRole(doc.role)
        ? 'The Super Admin account is managed from its own profile'
        : 'This account is not in a competition you run');
    }
    return doc;
  }

  // ─── Read ───────────────────────────────────────────────────────────────

  /** Gmail's state for the banner: the shared count from the database. */
  async gmailStatus() {
    const status = await this.email?.getQuotaStatus?.();
    return status || { provider: null, sentLast24h: null, dailyLimit: null, reserve: null, exhausted: false, quotaExhaustedUntil: null, byKind: {}, freesUp: [] };
  }

  /**
   * Change the daily limit and the reserve (Super Admin only; the route is
   * mounted on /api/superadmin alone). Recorded in History with the reason.
   */
  async updateEmailSettings(actor, { dailyLimit, reserve, reason } = {}) {
    if (!actor.isSuperAdmin) throw new AuthorizationError('Only the Super Admin can change the email limit');
    const why = requireReason(reason);
    const limit = Number(dailyLimit);
    const keep = Number(reserve);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100000) throw new ValidationError('Daily limit must be a whole number from 1 to 100000');
    if (!Number.isInteger(keep) || keep < 0 || keep >= limit) throw new ValidationError('Reserve must be a whole number from 0 to less than the daily limit');
    const ledger = this.email?.ledger;
    if (!ledger) throw new BusinessRuleError('Email settings are not available on this server');
    const before = await ledger.updateSettings({ dailyLimit: limit, reserve: keep }, actor.id);
    await this.corrections.record({
      actor, entity: 'email', entityId: 'main', action: 'EMAIL_SETTINGS_UPDATED', label: 'Email daily limit', reason: why,
      before, after: { dailyLimit: limit, reserve: keep }, fields: ['dailyLimit', 'reserve'],
    });
    return this.gmailStatus();
  }

  /**
   * Reset requests of the last 24 h the actor may see, newest first, with the
   * code itself while it is still valid. Shown codes are audited.
   */
  async list(actor, now = new Date()) {
    await this.log.sweepExpired(now);
    const rows = await this.log.model.find({ requestedAt: { $gte: new Date(now.getTime() - LIST_WINDOW_MS) } })
      .select('+codeEncrypted')
      .sort({ requestedAt: -1 })
      .limit(LIST_LIMIT)
      .lean();
    const scope = await this.scopeOf(actor);
    const visible = rows.filter((r) => this.inScope(scope, r.accountType, r.account, r.accountRole));

    let revealsLeft = REVEALS_PER_HOUR - await this._revealsInLastHour(actor, now);
    const out = [];
    for (const row of visible) {
      const code = this.log.readCode(row, now);
      const seen = (row.revealedBy || []).some((r) => String(r.admin) === String(actor.id));
      let shown = null;
      let hiddenReason = null;
      if (code) {
        if (seen) {
          shown = code;
        } else if (revealsLeft > 0 && await this._recordReveal(actor, row, now)) {
          revealsLeft -= 1;
          shown = code;
        } else {
          hiddenReason = 'limit';
        }
      }
      out.push(this._view(row, now, shown, hiddenReason));
    }
    return {
      gmail: await this.gmailStatus(),
      revealLimit: { perHour: REVEALS_PER_HOUR, left: Math.max(revealsLeft, 0) },
      requests: out,
    };
  }

  _view(row, now, code, hiddenReason) {
    const expired = new Date(row.expiresAt) <= now;
    const state = row.closedReason || (expired ? 'expired' : 'open');
    return {
      _id: String(row._id),
      kind: row.kind,
      accountType: row.accountType,
      accountId: String(row.account),
      name: row.name,
      login: row.login,
      sentTo: row.sentTo,
      requestedAt: row.requestedAt,
      expiresAt: row.expiresAt,
      delivery: row.delivery,
      source: row.source,
      state,
      code: code || null,
      codeHidden: hiddenReason,
      revealedBy: (row.revealedBy || []).map((r) => ({ name: r.name, at: r.at })),
    };
  }

  async _revealsInLastHour(actor, now) {
    const since = new Date(now.getTime() - 60 * 60 * 1000);
    const rows = await this.log.model.find(
      { revealedBy: { $elemMatch: { admin: oidOf(actor.id), at: { $gte: since } } } },
      { revealedBy: 1 }
    ).lean();
    return rows.length;
  }

  /**
   * Note that this admin was shown this code, once. Guarded on the admin not
   * being in `revealedBy` yet, so two refreshes at once record one showing.
   * @returns {Promise<boolean>} whether the code may be shown
   */
  async _recordReveal(actor, row, now) {
    const res = await this.log.model.updateOne(
      { _id: row._id, 'revealedBy.admin': { $ne: oidOf(actor.id) } },
      { $push: { revealedBy: { admin: oidOf(actor.id), name: actor.name || null, at: now } } }
    );
    if (!res.modifiedCount) return true; // a parallel refresh recorded this showing
    await this.corrections.record({
      actor, entity: row.accountType, entityId: row.account, action: 'RESET_CODE_SHOWN', label: row.name,
      reason: null,
      extra: { requestId: String(row._id), kind: row.kind, login: row.login, delivery: row.delivery },
    });
    return true;
  }

  /** Find accounts in scope by name, email or Player ID. */
  async search(actor, { q, type } = {}) {
    const text = String(q || '').trim();
    if (text.length < 2) throw new ValidationError('Type at least two characters');
    const scope = await this.scopeOf(actor);
    const rx = new RegExp(escapeRx(text.slice(0, 60)), 'i');
    const parts = text.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => new RegExp(`^${escapeRx(p)}`, 'i'));
    const nameOr = parts.length === 2
      ? [{ firstName: parts[0], lastName: parts[1] }, { firstName: rx }, { lastName: rx }]
      : [{ firstName: rx }, { lastName: rx }];
    const types = (type ? [type] : ACCOUNT_TYPES).filter((t) => (scope === null ? true : t !== 'admin'));
    const results = await Promise.all(types.map(async (t) => {
      this._model(t);
      const or = t === 'admin' ? [{ name: rx }, { email: rx }] : [...nameOr, { email: rx }, ...(t === 'player' ? [{ loginId: rx }] : [])];
      const filter = { $or: or };
      if (scope !== null) filter._id = { $in: [...scope[t]].map((id) => new mongoose.Types.ObjectId(id)) };
      if (t === 'admin') filter.role = { $nin: SUPERADMIN_ROLES };
      const rows = await this._model(t).find(filter).limit(25).lean();
      return rows.map((r) => ({
        _id: String(r._id), type: t, name: nameOf(r), login: loginOf(r, t), email: r.email || null,
        emailType: t === 'player' ? (r.emailType || 'self') : null, isActive: r.isActive !== false,
      }));
    }));
    return results.flat().sort((a, b) => a.name.localeCompare(b.name)).slice(0, 60);
  }

  // ─── Write ──────────────────────────────────────────────────────────────

  /**
   * A fresh reset code, shown here and not emailed. The person types it on the
   * normal Forgot-password screen; the old code stops working.
   */
  async issueCode(actor, type, id) {
    const doc = await this._loadInScope(actor, type, id);
    const { code, expiresAt, requestId } = await this.otp.generateAndSendOTP(doc, type, { send: false, issuedBy: actor });
    await this.corrections.record({
      actor, entity: type, entityId: doc._id, action: 'RESET_CODE_ISSUED', label: nameOf(doc), reason: null,
      extra: { requestId, login: loginOf(doc, type) },
    });
    return { code, expiresAt, login: loginOf(doc, type), name: nameOf(doc), requestId };
  }

  /**
   * A temporary password, shown once; signs the account out everywhere. The
   * Super Admin's own tool (Fix → Accounts), with the same reason and record.
   */
  async temporaryPassword(actor, type, id, { reason } = {}) {
    const doc = await this._loadInScope(actor, type, id);
    const result = await this.accounts.resetPassword(actor, type, String(doc._id), { reason });
    if (doc.email) this.otp.notifyPasswordChanged?.(doc, type);
    return { ...result, name: nameOf(doc) };
  }

  /**
   * Correct the email of a coach, player or judge, with a reason. Signs the
   * account out everywhere and tells the old address.
   */
  async changeEmail(actor, type, id, { email, emailType, reason } = {}) {
    if (!EMAIL_TYPES.includes(type)) throw new BusinessRuleError('Only a coach, player or judge email can be changed here');
    const doc = await this._loadInScope(actor, type, id);
    const address = normalizeEmail(email || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new ValidationError('Enter a valid email address');
    const payload = { email: address, reason };
    if (type === 'player') {
      const kind = emailType || (doc.emailType === 'guardian' ? 'guardian' : 'self');
      if (!['self', 'guardian'].includes(kind)) throw new ValidationError('emailType must be self or guardian');
      if (kind !== (doc.emailType || 'self')) payload.emailType = kind;
    }
    if (address === doc.email && !payload.emailType) throw new ValidationError('That is already the email on this account');

    const oldEmail = doc.email || null;
    const view = await this.accounts.update(actor, type, String(doc._id), payload);
    await this.accounts._signOut(doc._id);
    if (oldEmail && oldEmail !== address) {
      this.otp.notifyEmailChanged?.(oldEmail, { userName: nameOf(doc), newEmail: address });
    }
    return { _id: String(doc._id), type, name: view.name, email: view.email, login: view.loginId || view.email, signedOut: true };
  }
}

module.exports = PasswordHelpdeskService;
module.exports.REVEALS_PER_HOUR = REVEALS_PER_HOUR;
