/**
 * The "Email coaches" desk (docs/participation-certificates-plan.md §2A.5, §5.3).
 *
 * The admin decides. Nothing here runs on its own except (a) marking a row
 * `uncertain` when a send died mid-flight and (b) draining a batch whose admin
 * ticked "continue automatically", after the configured morning hour.
 *
 * Allowance = Gmail daily limit − reserve (password resets etc.) − emails sent
 * in the last 24 h, from EmailService.getQuotaStatus(). Sends are serialised in
 * this process (one drain at a time) and every send re-reads the allowance,
 * so two admins pressing Send together cannot go over it.
 *
 * @module services/certificates/certificate-mail.service
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const CertificateEmail = require('../../models/CertificateEmail');
const CertificateIssue = require('../../models/CertificateIssue');
const CertificateMeet = require('../../models/CertificateMeet');
const { ValidationError, BusinessRuleError, AuthorizationError } = require('../../errors');
const { generateNotificationEmail } = require('../email/templates/notification.template');

const LEASE_MS = 5 * 60 * 1000;
const GAP_MS = 1200;
const IST_OFFSET_MIN = 330;

const oid = (id) => new mongoose.Types.ObjectId(String(id));

class CertificateMailService {
  constructor({ config, logger, emailService, certificateService, correctionService = null }) {
    this.config = config;
    this.logger = logger;
    this.email = emailService;
    this.certificates = certificateService;
    this.corrections = correctionService;
    this.chain = Promise.resolve();
    this.gapMs = GAP_MS;
  }

  /**
   * The shared Gmail picture (EmailService → EmailLedger, durable in MongoDB):
   * limit, used in the last 24 h, the reserve kept for password resets, and
   * what the certificates desk may use now (`allowance`).
   */
  async quota() {
    const q = this.email?.getQuotaStatus ? await this.email.getQuotaStatus() : {};
    const dailyLimit = q.dailyLimit || 500;
    const reserve = Number.isFinite(q.reserve) ? q.reserve : 100;
    const sent = q.sentLast24h;
    let allowance = Number.isFinite(q.availableForBulk) ? q.availableForBulk : Math.max(0, dailyLimit - reserve - (sent || 0));
    if (q.exhausted || q.degraded) allowance = 0;
    return {
      provider: q.provider || null,
      dailyLimit,
      sentLast24h: sent,
      reserved: q.reserved || 0,
      reserve,
      allowance,
      exhausted: !!q.exhausted,
      degraded: !!q.degraded,
      quotaExhaustedUntil: q.quotaExhaustedUntil || null,
      byKind: q.byKind || {},
      freesUp: q.freesUp || [],
      mode: this.certificates.mode(),
    };
  }

  /** One row per coach with at least one issued certificate at this meet. */
  async status(actor, competitionId) {
    this.certificates.assertScope(actor, competitionId);
    const dry = this.certificates.mode() === 'dry-run';
    const issueMatch = { competition: oid(competitionId), status: 'issued', ...(dry ? {} : { dryRun: { $ne: true } }) };
    const perCoach = await CertificateIssue.aggregate([
      { $match: issueMatch },
      { $group: { _id: '$coach', count: { $sum: 1 }, team: { $first: '$team' }, teamName: { $first: '$snapshot.teamName' }, coachName: { $first: '$snapshot.coachName' } } },
    ]);
    const Coach = mongoose.model('Coach');
    const coaches = new Map((await Coach.find({ _id: { $in: perCoach.map((c) => c._id) } }).select('email firstName lastName').lean()).map((c) => [String(c._id), c]));
    const emails = await CertificateEmail.find({ competition: competitionId, ...(dry ? {} : { dryRun: { $ne: true } }) }).sort({ createdAt: 1 }).lean();
    const byCoach = new Map();
    for (const e of emails) {
      const k = String(e.coach);
      if (!byCoach.has(k)) byCoach.set(k, []);
      byCoach.get(k).push(e);
    }
    const rows = perCoach.map((c) => {
      const k = String(c._id);
      const coach = coaches.get(k);
      const history = byCoach.get(k) || [];
      const sent = history.filter((e) => e.status === 'sent');
      const last = sent[sent.length - 1] || null;
      const queued = history.find((e) => e.status === 'queued' || e.status === 'sending');
      const latest = history[history.length - 1] || null;
      let state = 'not_emailed';
      if (!coach?.email) state = 'no_email';
      else if (queued) state = 'queued';
      else if (latest && ['failed', 'uncertain'].includes(latest.status)) state = latest.status;
      else if (last && c.count > (last.certificatesIncluded || 0)) state = 'new_since';
      else if (last) state = 'emailed';
      return {
        coachId: k,
        coachName: coach ? `${coach.firstName || ''} ${coach.lastName || ''}`.trim() : c.coachName,
        email: coach?.email || null,
        teamId: String(c.team),
        teamName: c.teamName,
        certificates: c.count,
        state,
        lastSentAt: last?.sentAt || null,
        lastIncluded: last?.certificatesIncluded || 0,
        newSince: last ? Math.max(0, c.count - (last.certificatesIncluded || 0)) : c.count,
        queuedAt: queued?.queuedAt || null,
        carriedOver: !!queued?.carriedOver,
        autoContinue: !!queued?.autoContinue,
        lastError: latest && ['failed', 'uncertain'].includes(latest.status) ? (latest.lastError || latest.status) : null,
        sentCount: sent.length,
      };
    }).sort((a, b) => a.teamName.localeCompare(b.teamName));
    const totals = rows.reduce((t, r) => { t[r.state] = (t[r.state] || 0) + 1; return t; }, {});
    return { quota: await this.quota(), coaches: rows, totals, queued: rows.filter((r) => r.state === 'queued').length };
  }

  /**
   * Queue the chosen coaches and send what the allowance permits now.
   * @param {Object} body - { coachIds: string[], sendNow?: number, autoContinue?: boolean }
   */
  async send(actor, competitionId, { coachIds = [], sendNow, autoContinue = false } = {}) {
    this.certificates.assertScope(actor, competitionId);
    if (this.certificates.mode() === 'off') throw new BusinessRuleError('Certificates are switched off on this server (CERTIFICATES_MODE=off)');
    const settings = await CertificateMeet.findOne({ competition: competitionId }).lean();
    if (!settings?.enabled) throw new BusinessRuleError('Certificates are not switched on for this competition');
    const ids = [...new Set((coachIds || []).map(String))].filter((id) => mongoose.isValidObjectId(id));
    if (!ids.length) throw new ValidationError('Pick at least one coach');
    if (ids.length > 1000) throw new ValidationError('Too many coaches in one go');

    const { coaches } = await this.status(actor, competitionId);
    const byId = new Map(coaches.map((c) => [c.coachId, c]));
    const batch = crypto.randomBytes(6).toString('hex');
    const dryRun = this.certificates.mode() === 'dry-run';
    let queued = 0;
    const skipped = [];
    for (const id of ids) {
      const c = byId.get(id);
      if (!c) { skipped.push({ coachId: id, reason: 'no certificates' }); continue; }
      if (!c.email) { skipped.push({ coachId: id, reason: 'no email address' }); continue; }
      try {
        // eslint-disable-next-line no-await-in-loop
        await CertificateEmail.create({
          competition: competitionId, batch, coach: id, team: c.teamId, teamName: c.teamName, coachName: c.coachName,
          email: c.email, status: 'queued', autoContinue: !!autoContinue, createdBy: actor.id, createdByName: actor.name || null, dryRun,
        });
        queued += 1;
      } catch (error) {
        if (error.code === 11000) { skipped.push({ coachId: id, reason: 'already queued' }); continue; }
        throw error;
      }
    }
    await this.corrections?.record?.({
      actor, entity: 'certificate_settings', entityId: competitionId, action: 'CERTIFICATE_EMAILS_QUEUED',
      label: `${queued} coach email(s) queued`, reason: autoContinue ? 'Continue automatically' : 'Manual', competitionId,
      extra: { batch, requested: ids.length },
    });
    const limit = sendNow === undefined || sendNow === null ? Infinity : Math.max(0, parseInt(sendNow, 10) || 0);
    const result = limit > 0 ? await this.drain(competitionId, limit) : { sent: 0, failed: 0, stoppedBy: 'asked' };
    return { batch, queued, skipped, ...result, ...(await this._left(competitionId)) };
  }

  async continue(actor, competitionId, { sendNow } = {}) {
    this.certificates.assertScope(actor, competitionId);
    const limit = sendNow === undefined || sendNow === null ? Infinity : Math.max(0, parseInt(sendNow, 10) || 0);
    const result = await this.drain(competitionId, limit);
    return { ...result, ...(await this._left(competitionId)) };
  }

  async cancelQueued(actor, competitionId, { coachIds } = {}) {
    this.certificates.assertScope(actor, competitionId);
    const filter = { competition: competitionId, status: 'queued' };
    if (Array.isArray(coachIds) && coachIds.length) filter.coach = { $in: coachIds.filter((id) => mongoose.isValidObjectId(id)) };
    const r = await CertificateEmail.updateMany(filter, { $set: { status: 'cancelled' } });
    return { cancelled: r.modifiedCount };
  }

  async retryFailed(actor, competitionId) {
    this.certificates.assertScope(actor, competitionId);
    const rows = await CertificateEmail.find({ competition: competitionId, status: { $in: ['failed', 'uncertain'] } }).lean();
    let requeued = 0;
    for (const row of rows) {
      // Only the latest failed row per coach, and only if the coach isn't queued already.
      // eslint-disable-next-line no-await-in-loop
      const newer = await CertificateEmail.exists({ competition: competitionId, coach: row.coach, createdAt: { $gt: row.createdAt } });
      if (newer) continue;
      try {
        // eslint-disable-next-line no-await-in-loop
        await CertificateEmail.updateOne({ _id: row._id }, { $set: { status: 'queued', queuedAt: new Date(), lastError: null } });
        requeued += 1;
      } catch (error) {
        if (error.code !== 11000) throw error;
      }
    }
    return { requeued };
  }

  async _left(competitionId) {
    const left = await CertificateEmail.countDocuments({ competition: competitionId, status: 'queued' });
    return { left, quota: await this.quota() };
  }

  /** Serialise drains in this process. */
  drain(competitionId, limit = Infinity, { autoOnly = false } = {}) {
    const run = this.chain.then(() => this._drain(competitionId, limit, { autoOnly }));
    this.chain = run.catch(() => {});
    return run;
  }

  async _drain(competitionId, limit, { autoOnly }) {
    let sent = 0;
    let failed = 0;
    let stoppedBy = null;
    const settingsCache = new Map();
    while (sent + failed < limit) {
      const filter = { status: 'queued' };
      if (competitionId) filter.competition = competitionId;
      if (autoOnly) filter.autoContinue = true;
      // eslint-disable-next-line no-await-in-loop
      const row = await CertificateEmail.findOneAndUpdate(
        filter,
        { $set: { status: 'sending', leaseUntil: new Date(Date.now() + LEASE_MS) }, $inc: { attempts: 1 } },
        { sort: { queuedAt: 1 }, new: true }
      ).lean();
      if (!row) { stoppedBy = stoppedBy || 'done'; break; }
      // One slot of today's allowance, reserved atomically across every
      // process (EmailLedger): two admins pressing Send can't overshoot.
      // eslint-disable-next-line no-await-in-loop
      const slot = await this._reserveSlot(row.competition);
      if (!slot.granted) {
        // eslint-disable-next-line no-await-in-loop
        await CertificateEmail.updateOne({ _id: row._id }, { $set: { status: 'queued', leaseUntil: null }, $inc: { attempts: -1 } });
        // eslint-disable-next-line no-await-in-loop
        const q = await this.quota();
        stoppedBy = q.exhausted ? 'gmail-limit' : 'daily-limit';
        break;
      }
      // eslint-disable-next-line no-await-in-loop
      const outcome = await this._sendOne(row, settingsCache, slot.ids[0]);
      if (outcome === 'sent') sent += 1;
      else if (outcome === 'quota') { stoppedBy = 'gmail-limit'; break; } else failed += 1;
      // eslint-disable-next-line no-await-in-loop
      if (this.gapMs) await new Promise((r) => setTimeout(r, this.gapMs));
    }
    if (!stoppedBy) stoppedBy = 'asked';
    // Whatever is still queued for this meet was carried over.
    if (competitionId) {
      await CertificateEmail.updateMany({ competition: competitionId, status: 'queued', carriedOver: false }, { $set: { carriedOver: true } });
    }
    if (sent || failed) this.logger.info('Certificate emails sent', { competitionId: competitionId ? String(competitionId) : 'auto', sent, failed, stoppedBy });
    return { sent, failed, stoppedBy };
  }

  async _reserveSlot(competition) {
    const ledger = this.email?.ledger;
    if (!ledger?.reserve) {
      const q = await this.quota();
      return q.allowance > 0 ? { granted: 1, ids: [null] } : { granted: 0, ids: [] };
    }
    return ledger.reserve({ n: 1, kind: 'certificates', competition });
  }

  async _sendOne(row, settingsCache, reservationId = null) {
    const key = String(row.competition);
    if (!settingsCache.has(key)) {
      const s = await CertificateMeet.findOne({ competition: row.competition }).lean();
      const meet = await mongoose.model('Competition').findById(row.competition).select('name').lean();
      settingsCache.set(key, { s, meet });
    }
    const { s, meet } = settingsCache.get(key);
    const dry = this.certificates.mode() === 'dry-run';
    const count = await CertificateIssue.countDocuments({ competition: row.competition, coach: row.coach, status: 'issued', ...(dry ? {} : { dryRun: { $ne: true } }) });
    const link = this.certificates.publicLink(s.publicCode, { team: String(row.team) });
    const { subject, text, html } = generateNotificationEmail({
      userName: row.coachName || 'Coach',
      title: `Participation certificates: ${meet?.name || 'competition'}`,
      message: `${count} participation certificate${count === 1 ? '' : 's'} for ${row.teamName || 'your team'} ${count === 1 ? 'is' : 'are'} ready to view and download. `
        + 'More appear on the same page as scores are published, so keep the link. You can also scan the QR code at the venue, or open Certificates on your coach dashboard.',
      actionUrl: link,
      actionText: 'View certificates',
    });
    let to = row.email;
    if (dry || row.dryRun) {
      to = String(this.config.get('certificates.dryRunTo') || '').trim();
      if (!to) {
        await CertificateEmail.updateOne({ _id: row._id }, { $set: { status: 'failed', lastError: 'Dry run: CERTIFICATES_DRYRUN_TO is not set', leaseUntil: null } });
        if (reservationId) await this.email?.ledger?.release?.([reservationId]);
        return 'failed';
      }
    }
    try {
      const result = await this.email.sendEmail({ to, subject: dry ? `[DRY RUN for ${row.email}] ${subject}` : subject, text, html,
        kind: 'certificates',
        competition: row.competition,
        reservationId,
      });
      await CertificateEmail.updateOne({ _id: row._id }, {
        $set: { status: 'sent', sentAt: new Date(), messageId: result?.messageId || null, certificatesIncluded: count, leaseUntil: null, lastError: null },
      });
      return 'sent';
    } catch (error) {
      if (error.code === 'EMAIL_QUOTA_EXHAUSTED') {
        await CertificateEmail.updateOne({ _id: row._id }, { $set: { status: 'queued', leaseUntil: null, carriedOver: true }, $inc: { attempts: -1 } });
        return 'quota';
      }
      await CertificateEmail.updateOne({ _id: row._id }, { $set: { status: 'failed', lastError: String(error.message || error).slice(0, 300), leaseUntil: null } });
      return 'failed';
    }
  }

  /** Heartbeat: dead sends → uncertain; auto-continue batches after the morning hour. */
  async tick(now = new Date()) {
    await CertificateEmail.updateMany(
      { status: 'sending', leaseUntil: { $lt: now } },
      { $set: { status: 'uncertain', lastError: 'The server stopped while this email was being sent. It may or may not have arrived.' } }
    );
    if (this.certificates.mode() === 'off') return;
    const hour = Number(this.config.get('certificates.autoContinueHourIst'));
    const istMinutes = (now.getUTCHours() * 60 + now.getUTCMinutes() + IST_OFFSET_MIN) % (24 * 60);
    if (Number.isFinite(hour) && istMinutes < hour * 60) return;
    const any = await CertificateEmail.exists({ status: 'queued', autoContinue: true });
    if (any) await this.drain(null, Infinity, { autoOnly: true });
  }

  static assertSuper(actor) {
    if (!actor?.isSuperAdmin) throw new AuthorizationError('Super Admin only');
  }
}

module.exports = CertificateMailService;
