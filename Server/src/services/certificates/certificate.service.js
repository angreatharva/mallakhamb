/**
 * Participation certificates for a meet (docs/participation-certificates-plan.md §5).
 *
 * ISSUE: a player gets ONE certificate per meet as soon as any of their
 * scores is PUBLIC (published-score.util — the same rule the results board
 * uses) and not marked absent. Gender, age group and apparatus come from the
 * ENTRY (owner, 2026-11-29). The unique index on CertificateIssue makes it
 * once-only even if two reconcilers race.
 *
 * TRIGGER: no hook in each of the four lock paths. `reconcile(meet)` reads
 * what is public and issues what is missing; it is idempotent. Scoring nudges
 * it after every score write (debounced), and a heartbeat re-runs it every few
 * minutes for meets that are on, so a nudge lost to a restart costs minutes,
 * not a certificate.
 *
 * DELIVERY: a public page with filters (+ QR), the coach dashboard and the
 * admin board. PDFs are rendered on demand from template + snapshot; nothing
 * is stored. Coach emails are the separate, manual Email coaches desk
 * (certificate-mail.service).
 *
 * @module services/certificates/certificate.service
 */

const mongoose = require('mongoose');
const QRCode = require('qrcode');
const { PDFDocument, rgb, StandardFonts } = require('pdf-lib');
const CertificateIssue = require('../../models/CertificateIssue');
const CertificateMeet = require('../../models/CertificateMeet');
const CertificateTemplate = require('../../models/CertificateTemplate');
const { publishedScoreQuery, publishedPlayerScores } = require('../../utils/scoring/published-score.util');
const { apparatusList } = require('../../utils/data/apparatus.util');
const { ageGroupLabel, sortAgeGroups } = require('../../config/cop-rules');
const { mayActOnCompetition } = require('../../utils/security/competition-access.util');
const { ValidationError, NotFoundError, BusinessRuleError, AuthorizationError } = require('../../errors');
const { render } = require('./certificate-renderer');
const { BINDINGS, titleCase } = require('./certificate-bindings');

const HEARTBEAT_MS = 5 * 60 * 1000;
const NUDGE_DEBOUNCE_MS = 20 * 1000;
const AFTER_END_DAYS = 3;
const ZIP_MAX = 200;
const PAGE_SIZE = 100;

const isId = (id) => mongoose.isValidObjectId(String(id || ''));
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const esc = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 'Pole Mallakhamb' / 'pole' / 'Pole' → 'Pole Mallakhamb'. */
function canonicalApparatus(name) {
  const t = String(name || '').toLowerCase();
  if (t.includes('pole')) return 'Pole Mallakhamb';
  if (t.includes('rope')) return 'Rope Mallakhamb';
  if (t.includes('hanging')) return 'Hanging Mallakhamb';
  return null;
}
const APPARATUS_ORDER = ['Pole Mallakhamb', 'Rope Mallakhamb', 'Hanging Mallakhamb'];
const sortApparatus = (list) => [...new Set(list.map(canonicalApparatus).filter(Boolean))]
  .sort((a, b) => APPARATUS_ORDER.indexOf(a) - APPARATUS_ORDER.indexOf(b));

/** A short public code from the meet's name + year: 'Late Bhausaheb Ranade Divisional…' 2026 → 'lbrd26'. */
function suggestCode(name, year) {
  const initials = String(name || '').split(/[^A-Za-z0-9]+/).filter(Boolean)
    .filter((w) => !/^(the|of|and|for|at|in)$/i.test(w))
    .map((w) => (/^\d+$/.test(w) ? '' : w[0])).join('').toLowerCase().slice(0, 8);
  const yy = String(year || new Date().getFullYear()).slice(-2);
  return `${initials || 'meet'}${yy}`.replace(/[^a-z0-9-]/g, '').slice(0, 20);
}

function actorCanSee(actor, competitionId) {
  if (!actor) return false;
  if (actor.isSuperAdmin) return true;
  return mayActOnCompetition({ role: 'admin', competitions: actor.competitions || [] }, 'admin', competitionId);
}

class CertificateService {
  constructor({ config, logger, correctionService = null, metrics = null }) {
    this.config = config;
    this.logger = logger;
    this.corrections = correctionService;
    this.metrics = metrics;
    this.mail = null; // CertificateMailService, wired after construction
    this.timers = new Map();
    this.running = new Map();
    this.heartbeat = null;
    this.stopped = false;
  }

  mode() {
    const m = String(this.config.get('certificates.mode') || 'live').toLowerCase();
    return ['live', 'dry-run', 'off'].includes(m) ? m : 'live';
  }

  publicBaseUrl() {
    return String(this.config.get('server.frontendUrl') || this.config.get('server.clientUrl') || '').replace(/\/+$/, '');
  }

  publicLink(code, params = {}) {
    const qs = new URLSearchParams({ c: code, ...params }).toString();
    return `${this.publicBaseUrl()}/certificates?${qs}`;
  }

  assertScope(actor, competitionId) {
    if (!isId(competitionId)) throw new NotFoundError('Competition', competitionId);
    if (!actorCanSee(actor, competitionId)) throw new AuthorizationError('You can only manage certificates for the competitions you run');
  }

  // ---------------------------------------------------------------- settings

  async _meet(competitionId) {
    const Competition = mongoose.model('Competition');
    const meet = await Competition.findById(competitionId)
      .select('name place year startDate endDate status level competitionTypes apparatusByGender apparatusConfig ageGroups customAgeGroups')
      .lean();
    if (!meet) throw new NotFoundError('Competition', competitionId);
    return meet;
  }

  async _uniqueCode(base, excludeCompetition = null) {
    let code = base;
    for (let i = 2; i < 200; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const taken = await CertificateMeet.exists({ publicCode: code, ...(excludeCompetition ? { competition: { $ne: excludeCompetition } } : {}) });
      if (!taken) return code;
      code = `${base}-${i}`.slice(0, 24);
    }
    return `${base}-${Date.now().toString(36)}`.slice(0, 24);
  }

  /** The meet's settings, creating a default (off) row on first look. */
  async ensureSettings(competitionId) {
    const existing = await CertificateMeet.findOne({ competition: competitionId }).lean();
    if (existing) return existing;
    const meet = await this._meet(competitionId);
    const code = await this._uniqueCode(suggestCode(meet.name, meet.year || new Date(meet.startDate).getUTCFullYear()));
    try {
      return (await CertificateMeet.create({ competition: competitionId, publicCode: code })).toObject();
    } catch (error) {
      if (error.code === 11000) return CertificateMeet.findOne({ competition: competitionId }).lean();
      throw error;
    }
  }

  /** Apparatus the meet runs per gender that the template has no option for. */
  _coverageWarnings(meet, template) {
    if (!template) return [];
    const field = (template.fields || []).find((f) => f.bind === 'entry.apparatus');
    const warnings = [];
    if (!(template.fields || []).some((f) => f.bind === 'entry.gender')) {
      warnings.push('The template has no Men\'s / Women\'s field, so gender is not marked.');
    }
    if (!field) {
      warnings.push('The template has no apparatus field, so apparatus are not marked.');
      return warnings;
    }
    const onTemplate = new Set(field.options.map((o) => o.value));
    // Stored per competition type, then gender ({competition_1: {Male: [...]}});
    // older meets have the gender level only. The certificate reads Competition I.
    const raw = meet.apparatusByGender || {};
    const byGender = raw.competition_1 || (raw.Male || raw.Female ? raw : {});
    for (const gender of ['Male', 'Female']) {
      const missing = sortApparatus(byGender[gender] || []).filter((a) => !onTemplate.has(a));
      if (missing.length) {
        warnings.push(`${gender === 'Male' ? 'Boys' : 'Girls'} compete on ${missing.map((a) => a.replace(' Mallakhamb', '')).join(', ')}, which the template does not list. `
          + (field.whenNoMatch === 'leave'
            ? 'For a player entered only for those, the apparatus line is left as printed.'
            : 'For a player entered only for those, every listed apparatus is struck through.'));
      }
    }
    return warnings;
  }

  async getSettings(actor, competitionId) {
    this.assertScope(actor, competitionId);
    const settings = await this.ensureSettings(competitionId);
    const meet = await this._meet(competitionId);
    const template = settings.template ? await CertificateTemplate.findById(settings.template).lean() : null;
    const counts = await this.counts(competitionId);
    return {
      settings,
      template: template ? { _id: template._id, name: template.name, status: template.status, version: template.version } : null,
      warnings: this._coverageWarnings(meet, template),
      counts,
      mode: this.mode(),
      publicUrl: this.publicLink(settings.publicCode),
    };
  }

  async saveSettings(actor, competitionId, { enabled, templateId, publicCode, paused } = {}) {
    if (!actor?.isSuperAdmin) throw new AuthorizationError('Only the Super Admin changes certificate settings');
    this.assertScope(actor, competitionId);
    const current = await this.ensureSettings(competitionId);
    const set = { updatedBy: actor.id };
    if (templateId !== undefined) {
      if (templateId === null || templateId === '') {
        set.template = null;
      } else {
        if (!isId(templateId)) throw new ValidationError('Pick a template');
        const t = await CertificateTemplate.findById(templateId).lean();
        if (!t) throw new NotFoundError('Certificate template', templateId);
        if (t.status !== 'verified') throw new BusinessRuleError('Only a verified template can be used. Open it in Certificates → Templates and verify the samples first.');
        const issued = await CertificateIssue.exists({ competition: competitionId, template: { $ne: t._id } });
        if (issued && String(current.template || '') !== String(t._id)) {
          this.logger.info('Certificate template switched after issuing', { competitionId: String(competitionId) });
        }
        set.template = t._id;
      }
    }
    if (publicCode !== undefined) {
      const code = String(publicCode || '').trim().toLowerCase();
      if (!/^[a-z0-9-]{3,24}$/.test(code)) throw new ValidationError('The public code is 3–24 letters, digits or dashes');
      if (await CertificateMeet.exists({ publicCode: code, competition: { $ne: competitionId } })) {
        throw new ValidationError('Another competition already uses that public code');
      }
      set.publicCode = code;
    }
    if (paused !== undefined) set.paused = !!paused;
    if (enabled !== undefined) {
      set.enabled = !!enabled;
      const templateAfter = set.template !== undefined ? set.template : current.template;
      if (set.enabled && !templateAfter) throw new BusinessRuleError('Pick a verified template before switching certificates on');
      if (set.enabled && !current.enabled) set.enabledAt = new Date();
    }
    const saved = await CertificateMeet.findOneAndUpdate({ competition: competitionId }, { $set: set }, { new: true }).lean();
    await this.corrections?.record?.({
      actor, entity: 'certificate_settings', entityId: competitionId, action: 'CERTIFICATE_SETTINGS_CHANGED',
      label: saved.publicCode, reason: 'Certificate settings', competitionId,
      before: { enabled: current.enabled, template: current.template ? String(current.template) : null, publicCode: current.publicCode, paused: current.paused },
      after: { enabled: saved.enabled, template: saved.template ? String(saved.template) : null, publicCode: saved.publicCode, paused: saved.paused },
    });
    if (saved.enabled && !saved.paused) this.nudge(competitionId, 0);
    return this.getSettings(actor, competitionId);
  }

  // ---------------------------------------------------------------- issuing

  /** Debounced reconcile after a score write. Never throws. */
  nudge(competitionId, delay = NUDGE_DEBOUNCE_MS) {
    if (!competitionId || this.stopped) return;
    const key = String(competitionId?._id || competitionId);
    if (this.timers.has(key)) return;
    const timer = setTimeout(() => {
      this.timers.delete(key);
      this.reconcile(key).catch((error) => this.logger.error('Certificate reconcile failed', { competitionId: key, error: error.message }));
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    this.timers.set(key, timer);
  }

  /**
   * Issue every certificate the meet has earned and not yet got.
   * @returns {Promise<{issued:number, skipped:number, reason?:string}>}
   */
  async reconcile(competitionId, { force = false } = {}) {
    const key = String(competitionId);
    if (this.running.get(key)) return this.running.get(key);
    const run = this._reconcile(key, { force }).finally(() => this.running.delete(key));
    this.running.set(key, run);
    return run;
  }

  async _reconcile(competitionId, { force }) {
    const mode = this.mode();
    if (mode === 'off' && !force) return { issued: 0, skipped: 0, reason: 'mode-off' };
    const settings = await CertificateMeet.findOne({ competition: competitionId }).lean();
    if (!settings?.enabled || !settings.template) return { issued: 0, skipped: 0, reason: 'disabled' };
    if (settings.paused && !force) return { issued: 0, skipped: 0, reason: 'paused' };

    const Score = mongoose.model('Score');
    const docs = await Score.find(publishedScoreQuery({ competition: competitionId }))
      .select('playerScores isLocked lockedApparatus competitionType')
      .lean();
    const performed = new Set();
    for (const doc of docs) {
      for (const row of publishedPlayerScores(doc)) {
        if (row.isAbsent) continue;
        if (row.playerId) performed.add(String(row.playerId));
      }
    }
    if (!performed.size) {
      await CertificateMeet.updateOne({ _id: settings._id }, { $set: { reconciledAt: new Date() } });
      return { issued: 0, skipped: 0 };
    }

    const have = new Set((await CertificateIssue.find({ competition: competitionId }).select('player').lean()).map((r) => String(r.player)));
    const todo = [...performed].filter((id) => !have.has(id));
    if (!todo.length) {
      await CertificateMeet.updateOne({ _id: settings._id }, { $set: { reconciledAt: new Date() } });
      return { issued: 0, skipped: 0 };
    }

    const Competition = mongoose.model('Competition');
    const meet = await Competition.findById(competitionId).select('registeredTeams customAgeGroups').lean();
    const entries = new Map();
    for (const rt of meet?.registeredTeams || []) {
      for (const p of rt.players || []) {
        if (p.player) entries.set(String(p.player), { team: rt.team, coach: rt.coach, entry: p });
      }
    }
    const Player = mongoose.model('Player');
    const Team = mongoose.model('Team');
    const Coach = mongoose.model('Coach');
    const players = new Map((await Player.find({ _id: { $in: todo } }).select('firstName lastName').lean()).map((p) => [String(p._id), p]));
    const teamIds = [...new Set(todo.map((id) => entries.get(id)?.team).filter(Boolean).map(String))];
    const teams = new Map((await Team.find({ _id: { $in: teamIds } }).select('name coach').lean()).map((t) => [String(t._id), t]));
    const coachIds = [...new Set(todo.map((id) => entries.get(id)?.coach).filter(Boolean).map(String))];
    const coaches = new Map((await Coach.find({ _id: { $in: coachIds } }).select('firstName lastName name').lean()).map((c) => [String(c._id), c]));

    let issued = 0;
    let skipped = 0;
    for (const playerId of todo) {
      const e = entries.get(playerId);
      const player = players.get(playerId);
      if (!e || !player) { skipped += 1; continue; }
      const entry = e.entry || {};
      const types = entry.apparatus && typeof entry.apparatus === 'object' && !Array.isArray(entry.apparatus) ? entry.apparatus : null;
      const list = types && types.competition_1 ? apparatusList(entry.apparatus, 'competition_1') : apparatusList(entry.apparatus);
      const team = teams.get(String(e.team));
      const coach = coaches.get(String(e.coach));
      const fullName = titleCase(`${player.firstName || ''} ${player.lastName || ''}`.replace(/\s+/g, ' ').trim());
      // eslint-disable-next-line no-await-in-loop
      const numbered = await CertificateMeet.findOneAndUpdate({ _id: settings._id }, { $inc: { nextNumber: 1 } }, { new: false }).lean();
      const number = `${settings.publicCode.toUpperCase()}-${String(numbered.nextNumber).padStart(4, '0')}`;
      try {
        // eslint-disable-next-line no-await-in-loop
        await CertificateIssue.create({
          competition: competitionId,
          player: playerId,
          team: e.team,
          coach: e.coach,
          template: settings.template,
          number,
          dryRun: this.mode() === 'dry-run',
          snapshot: {
            fullName,
            firstName: titleCase(player.firstName || ''),
            lastName: titleCase(player.lastName || ''),
            teamName: team?.name || '',
            coachName: coach ? titleCase(`${coach.firstName || coach.name || ''} ${coach.lastName || ''}`.trim()) : '',
            gender: entry.gender || '',
            ageGroup: entry.ageGroup || '',
            ageGroupLabel: entry.ageGroup ? ageGroupLabel(entry.ageGroup, meet.customAgeGroups || []) : '',
            apparatus: sortApparatus(list),
          },
        });
        issued += 1;
      } catch (error) {
        if (error.code === 11000) { skipped += 1; continue; }
        throw error;
      }
    }
    await CertificateMeet.updateOne({ _id: settings._id }, { $set: { reconciledAt: new Date() } });
    if (issued) {
      this.logger.info('Participation certificates issued', { competitionId, issued, skipped });
      this.metrics?.business?.certificatesIssued?.(issued);
    }
    return { issued, skipped };
  }

  async counts(competitionId) {
    const rows = await CertificateIssue.aggregate([
      { $match: { competition: oid(competitionId) } },
      { $group: { _id: { status: '$status', dryRun: '$dryRun' }, n: { $sum: 1 }, downloads: { $sum: '$downloads' } } },
    ]);
    const out = { issued: 0, revoked: 0, dryRun: 0, downloads: 0 };
    for (const r of rows) {
      if (r._id.dryRun) out.dryRun += r.n;
      if (r._id.status === 'revoked') out.revoked += r.n; else out.issued += r.n;
      out.downloads += r.downloads;
    }
    return out;
  }

  // -------------------------------------------------------------- heartbeat

  start() {
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      try {
        await this.tick();
      } catch (error) {
        this.logger.error('Certificate heartbeat failed', { error: error.message });
      } finally {
        if (!this.stopped) {
          this.heartbeat = setTimeout(tick, HEARTBEAT_MS);
          if (typeof this.heartbeat.unref === 'function') this.heartbeat.unref();
        }
      }
    };
    this.heartbeat = setTimeout(tick, 30 * 1000);
    if (typeof this.heartbeat.unref === 'function') this.heartbeat.unref();
  }

  stop() {
    this.stopped = true;
    if (this.heartbeat) clearTimeout(this.heartbeat);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  async tick() {
    if (this.mode() !== 'off') {
      const meets = await CertificateMeet.find({ enabled: true, paused: false }).select('competition').lean();
      if (meets.length) {
        const Competition = mongoose.model('Competition');
        const since = new Date(Date.now() - AFTER_END_DAYS * 24 * 60 * 60 * 1000);
        const live = await Competition.find({
          _id: { $in: meets.map((m) => m.competition) },
          $or: [{ status: 'ongoing' }, { endDate: { $gte: since } }],
        }).select('_id').lean();
        for (const m of live) {
          // eslint-disable-next-line no-await-in-loop
          await this.reconcile(String(m._id)).catch((error) => this.logger.error('Certificate reconcile failed', { competitionId: String(m._id), error: error.message }));
        }
      }
    }
    await this.mail?.tick?.();
  }

  // ------------------------------------------------------------- listing

  /**
   * Filtered list for one meet.
   * @param {Object} q - { team, gender, ageGroup, apparatus, q, page, coach, includeRevoked, includeDryRun }
   */
  async _list(competitionId, q = {}) {
    const match = { competition: oid(competitionId) };
    if (!q.includeRevoked) match.status = 'issued';
    if (!q.includeDryRun) match.dryRun = { $ne: true };
    if (q.coach) match.coach = oid(q.coach);
    const facetBase = { ...match };
    if (q.team && isId(q.team)) match.team = oid(q.team);
    if (q.gender) match['snapshot.gender'] = String(q.gender);
    if (q.ageGroup) match['snapshot.ageGroup'] = String(q.ageGroup);
    if (q.apparatus) {
      const a = canonicalApparatus(q.apparatus);
      if (a) match['snapshot.apparatus'] = a;
    }
    if (q.q) match['snapshot.fullName'] = { $regex: esc(String(q.q).trim().slice(0, 60)), $options: 'i' };

    const page = Math.max(1, parseInt(q.page, 10) || 1);
    const [items, total, teams, genders, ages, apparatus] = await Promise.all([
      CertificateIssue.find(match).sort({ 'snapshot.teamName': 1, 'snapshot.fullName': 1 })
        .skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE)
        .select('number status snapshot team coach issuedAt downloads revokedReason dryRun').lean(),
      CertificateIssue.countDocuments(match),
      CertificateIssue.aggregate([{ $match: facetBase }, { $group: { _id: '$team', name: { $first: '$snapshot.teamName' }, n: { $sum: 1 } } }, { $sort: { name: 1 } }]),
      CertificateIssue.distinct('snapshot.gender', facetBase),
      CertificateIssue.distinct('snapshot.ageGroup', facetBase),
      CertificateIssue.distinct('snapshot.apparatus', facetBase),
    ]);
    const ageLabels = new Map((await CertificateIssue.aggregate([
      { $match: facetBase }, { $group: { _id: '$snapshot.ageGroup', label: { $first: '$snapshot.ageGroupLabel' } } },
    ])).map((r) => [r._id, r.label || r._id]));
    return {
      items: items.map((it) => ({
        id: String(it._id),
        number: it.number,
        status: it.status,
        dryRun: !!it.dryRun,
        name: it.snapshot.fullName,
        team: it.snapshot.teamName,
        teamId: String(it.team),
        gender: it.snapshot.gender,
        ageGroup: it.snapshot.ageGroup,
        ageGroupLabel: it.snapshot.ageGroupLabel || it.snapshot.ageGroup,
        apparatus: it.snapshot.apparatus,
        issuedAt: it.issuedAt,
        downloads: it.downloads,
        revokedReason: it.revokedReason || null,
      })),
      total,
      page,
      pageSize: PAGE_SIZE,
      filters: {
        teams: teams.map((t) => ({ id: String(t._id), name: t.name, count: t.n })),
        genders: ['Male', 'Female'].filter((g) => genders.includes(g)),
        ageGroups: sortAgeGroups(ages.filter(Boolean)).map((g) => ({ value: g, label: ageLabels.get(g) || g })),
        apparatus: APPARATUS_ORDER.filter((a) => apparatus.includes(a)).map((a) => ({ value: a, label: a.replace(' Mallakhamb', '') })),
      },
    };
  }

  // --------------------------------------------------------------- public

  async publicMeets() {
    const settings = await CertificateMeet.find({ enabled: true, paused: false }).lean();
    if (!settings.length) return [];
    const withIssues = new Set((await CertificateIssue.aggregate([
      { $match: { competition: { $in: settings.map((s) => s.competition) }, status: 'issued', dryRun: { $ne: true } } },
      { $group: { _id: '$competition' } },
    ])).map((r) => String(r._id)));
    const Competition = mongoose.model('Competition');
    const meets = await Competition.find({ _id: { $in: settings.map((s) => s.competition) } })
      .select('name place startDate endDate level').lean();
    const byId = new Map(meets.map((m) => [String(m._id), m]));
    return settings
      .map((s) => ({ s, m: byId.get(String(s.competition)) }))
      .filter(({ m }) => m)
      .map(({ s, m }) => ({
        code: s.publicCode,
        competitionId: String(m._id),
        name: m.name,
        place: m.place,
        startDate: m.startDate,
        endDate: m.endDate,
        level: m.level,
        hasCertificates: withIssues.has(String(m._id)),
      }))
      .sort((a, b) => new Date(b.startDate) - new Date(a.startDate));
  }

  async _publicSettings(code) {
    const s = await CertificateMeet.findOne({ publicCode: String(code || '').toLowerCase().trim(), enabled: true, paused: false }).lean();
    if (!s) throw new NotFoundError('Certificates', code);
    return s;
  }

  async publicList(code, q = {}) {
    const s = await this._publicSettings(code);
    const meet = await this._meet(s.competition);
    const list = await this._list(s.competition, { ...q, includeRevoked: false, includeDryRun: false, coach: null });
    return { meet: { code: s.publicCode, name: meet.name, place: meet.place, startDate: meet.startDate, endDate: meet.endDate }, ...list };
  }

  /** Load an issue the public may download. */
  async publicIssue(issueId) {
    if (!isId(issueId)) throw new NotFoundError('Certificate', issueId);
    const issue = await CertificateIssue.findOne({ _id: issueId, status: 'issued', dryRun: { $ne: true } }).lean();
    if (!issue) throw new NotFoundError('Certificate', issueId);
    const s = await CertificateMeet.findOne({ competition: issue.competition, enabled: true, paused: false }).lean();
    if (!s) throw new NotFoundError('Certificate', issueId);
    return issue;
  }

  async publicZipItems(code, q = {}) {
    const s = await this._publicSettings(code);
    return this._zipItems(s.competition, { ...q, includeRevoked: false, includeDryRun: false });
  }

  // ---------------------------------------------------------------- coach

  async coachMeets(coachId) {
    const ids = await CertificateIssue.distinct('competition', { coach: oid(coachId), status: 'issued', dryRun: { $ne: true } });
    if (!ids.length) return [];
    const Competition = mongoose.model('Competition');
    const [meets, settings] = await Promise.all([
      Competition.find({ _id: { $in: ids } }).select('name place startDate endDate').lean(),
      CertificateMeet.find({ competition: { $in: ids } }).select('competition publicCode').lean(),
    ]);
    const codes = new Map(settings.map((s) => [String(s.competition), s.publicCode]));
    return meets.map((m) => ({ competitionId: String(m._id), name: m.name, place: m.place, startDate: m.startDate, endDate: m.endDate, code: codes.get(String(m._id)) || null }))
      .sort((a, b) => new Date(b.startDate) - new Date(a.startDate));
  }

  async coachList(coachId, competitionId, q = {}) {
    if (!isId(competitionId)) throw new NotFoundError('Competition', competitionId);
    const list = await this._list(competitionId, { ...q, coach: coachId, includeRevoked: false, includeDryRun: false });
    const s = await CertificateMeet.findOne({ competition: competitionId }).lean();
    return { ...list, publicUrl: s ? this.publicLink(s.publicCode) : null };
  }

  async coachIssue(coachId, issueId) {
    if (!isId(issueId)) throw new NotFoundError('Certificate', issueId);
    const issue = await CertificateIssue.findOne({ _id: issueId, coach: oid(coachId), status: 'issued', dryRun: { $ne: true } }).lean();
    if (!issue) throw new NotFoundError('Certificate', issueId);
    return issue;
  }

  async coachZipItems(coachId, competitionId, q = {}) {
    return this._zipItems(competitionId, { ...q, coach: coachId, includeRevoked: false, includeDryRun: false });
  }

  // ---------------------------------------------------------------- admin

  async board(actor, competitionId, q = {}) {
    this.assertScope(actor, competitionId);
    const list = await this._list(competitionId, { ...q, includeRevoked: true, includeDryRun: true });
    return { ...list, counts: await this.counts(competitionId) };
  }

  async adminIssue(actor, issueId) {
    if (!isId(issueId)) throw new NotFoundError('Certificate', issueId);
    const issue = await CertificateIssue.findById(issueId).lean();
    if (!issue) throw new NotFoundError('Certificate', issueId);
    this.assertScope(actor, issue.competition);
    return issue;
  }

  async adminZipItems(actor, competitionId, q = {}) {
    this.assertScope(actor, competitionId);
    return this._zipItems(competitionId, { ...q, includeRevoked: false, includeDryRun: true });
  }

  async issueNow(actor, competitionId) {
    this.assertScope(actor, competitionId);
    return this.reconcile(competitionId, { force: true });
  }

  async revoke(actor, issueId, { reason, restore = false } = {}) {
    if (!actor?.isSuperAdmin) throw new AuthorizationError('Only the Super Admin revokes certificates');
    const issue = await this.adminIssue(actor, issueId);
    const why = String(reason || '').trim();
    if (!restore && !why) throw new ValidationError('Give a reason');
    const set = restore
      ? { status: 'issued', revokedAt: null, revokedBy: null, revokedReason: null }
      : { status: 'revoked', revokedAt: new Date(), revokedBy: actor.id, revokedReason: why.slice(0, 200) };
    await CertificateIssue.updateOne({ _id: issue._id }, { $set: set });
    await this.corrections?.record?.({
      actor, entity: 'certificate', entityId: issue._id, action: restore ? 'CERTIFICATE_RESTORED' : 'CERTIFICATE_REVOKED',
      label: `${issue.snapshot.fullName} (${issue.number})`, reason: why || 'Restored', competitionId: issue.competition,
    });
    return { id: String(issue._id), status: set.status };
  }

  async correct(actor, issueId, changes = {}) {
    if (!actor?.isSuperAdmin) throw new AuthorizationError('Only the Super Admin corrects certificates');
    const issue = await this.adminIssue(actor, issueId);
    const why = String(changes.reason || '').trim();
    if (!why) throw new ValidationError('Give a reason');
    const set = {};
    const before = {};
    const after = {};
    for (const k of ['fullName', 'teamName']) {
      if (changes[k] !== undefined) {
        const v = String(changes[k] || '').replace(/\s+/g, ' ').trim();
        if (!v) throw new ValidationError(`${k === 'fullName' ? 'Name' : 'Team'} cannot be empty`);
        set[`snapshot.${k}`] = v.slice(0, 120);
        before[k] = issue.snapshot[k];
        after[k] = v;
      }
    }
    if (changes.gender !== undefined) {
      if (!['Male', 'Female'].includes(changes.gender)) throw new ValidationError('Gender is Male or Female');
      set['snapshot.gender'] = changes.gender; before.gender = issue.snapshot.gender; after.gender = changes.gender;
    }
    if (changes.apparatus !== undefined) {
      const list = sortApparatus(Array.isArray(changes.apparatus) ? changes.apparatus : []);
      if (!list.length) throw new ValidationError('Pick at least one apparatus');
      set['snapshot.apparatus'] = list; before.apparatus = issue.snapshot.apparatus.join(', '); after.apparatus = list.join(', ');
    }
    if (!Object.keys(set).length) throw new ValidationError('Nothing to change');
    set.correctedAt = new Date();
    await CertificateIssue.updateOne({ _id: issue._id }, { $set: set });
    await this.corrections?.record?.({
      actor, entity: 'certificate', entityId: issue._id, action: 'CERTIFICATE_CORRECTED',
      label: `${issue.snapshot.fullName} (${issue.number})`, reason: why, competitionId: issue.competition, before, after,
    });
    return CertificateIssue.findById(issue._id).lean();
  }

  /** Remove dry-run certificates (before the real meet). */
  async resetDryRun(actor, competitionId) {
    if (!actor?.isSuperAdmin) throw new AuthorizationError('Only the Super Admin resets dry-run certificates');
    this.assertScope(actor, competitionId);
    const issues = await CertificateIssue.deleteMany({ competition: competitionId, dryRun: true });
    const emails = await mongoose.model('CertificateEmail').deleteMany({ competition: competitionId, dryRun: true });
    await this.corrections?.record?.({
      actor, entity: 'certificate_settings', entityId: competitionId, action: 'CERTIFICATE_DRYRUN_RESET',
      label: 'Dry-run certificates removed', reason: `${issues.deletedCount} certificates, ${emails.deletedCount} emails`, competitionId,
    });
    return { certificates: issues.deletedCount, emails: emails.deletedCount };
  }

  // ------------------------------------------------------------ rendering

  async _template(id) {
    const t = await CertificateTemplate.findById(id).select('+pdf').lean();
    if (!t) throw new NotFoundError('Certificate template', id);
    if (t.pdf && t.pdf.buffer) t.pdf = Buffer.from(t.pdf.buffer);
    return t;
  }

  async _meetForRender(competitionId) {
    return mongoose.model('Competition').findById(competitionId).select('name place startDate endDate').lean();
  }

  /**
   * The template a meet's certificates are drawn with: the meet's CURRENT one
   * (so switching to a corrected template fixes certificates already issued),
   * else the one the certificate was issued with. The snapshot (name, team,
   * gender, apparatus) stays frozen either way.
   */
  async _templateIdFor(competitionId, fallback) {
    const s = await CertificateMeet.findOne({ competition: competitionId }).select('template').lean();
    return s?.template || fallback;
  }

  /** One certificate → {bytes, fileName}. Counts the download. */
  async pdfFor(issue, { count = true } = {}) {
    const templateId = await this._templateIdFor(issue.competition, issue.template);
    const [template, meet] = await Promise.all([this._template(templateId), this._meetForRender(issue.competition)]);
    const [out] = await render(template, [{ snapshot: issue.snapshot, issue }], meet);
    if (count) {
      CertificateIssue.updateOne({ _id: issue._id }, { $inc: { downloads: 1 }, $set: { lastDownloadedAt: new Date() } }).catch(() => {});
      this.metrics?.business?.certificateDownloaded?.('pdf');
    }
    return { bytes: out.bytes, fileName: fileNameFor(issue) };
  }

  async _zipItems(competitionId, q) {
    const match = { competition: oid(competitionId) };
    if (!q.includeRevoked) match.status = 'issued';
    if (!q.includeDryRun) match.dryRun = { $ne: true };
    if (q.coach) match.coach = oid(q.coach);
    if (q.team && isId(q.team)) match.team = oid(q.team);
    if (q.gender) match['snapshot.gender'] = String(q.gender);
    if (q.ageGroup) match['snapshot.ageGroup'] = String(q.ageGroup);
    if (q.apparatus) { const a = canonicalApparatus(q.apparatus); if (a) match['snapshot.apparatus'] = a; }
    if (q.q) match['snapshot.fullName'] = { $regex: esc(String(q.q).trim().slice(0, 60)), $options: 'i' };
    const total = await CertificateIssue.countDocuments(match);
    if (!total) throw new NotFoundError('Certificates', 'filter');
    if (total > ZIP_MAX) throw new BusinessRuleError(`${total} certificates match. Narrow the filter (for example by team) to ${ZIP_MAX} or fewer for one ZIP.`);
    const issues = await CertificateIssue.find(match).sort({ 'snapshot.teamName': 1, 'snapshot.fullName': 1 }).lean();
    return { issues, competitionId };
  }

  /**
   * Stream a ZIP of certificates to `res`.
   * @param {{issues: Array, competitionId: string}} set
   */
  async streamZip(set, res, zipName) {
    // archiver 8: classes, not the old archiver('zip') factory.
    // eslint-disable-next-line global-require
    const { ZipArchive } = require('archiver');
    const meetTemplate = await this._templateIdFor(set.competitionId, null);
    const byTemplate = new Map();
    for (const i of set.issues) {
      const k = String(meetTemplate || i.template);
      if (!byTemplate.has(k)) byTemplate.set(k, []);
      byTemplate.get(k).push(i);
    }
    const meet = await this._meetForRender(set.competitionId);
    const zip = new ZipArchive({ zlib: { level: 1 } });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition('attachment', zipName));
    res.setHeader('Cache-Control', 'private, no-store');
    zip.on('warning', (e) => this.logger.warn('Certificate ZIP warning', { error: e.message }));
    zip.pipe(res);
    const used = new Set();
    for (const [templateId, issues] of byTemplate) {
      // eslint-disable-next-line no-await-in-loop
      const template = await this._template(templateId);
      // eslint-disable-next-line no-await-in-loop
      const outs = await render(template, issues.map((i) => ({ snapshot: i.snapshot, issue: i })), meet);
      outs.forEach((o, n) => {
        let name = fileNameFor(issues[n]);
        if (used.has(name)) name = name.replace(/\.pdf$/, ` (${issues[n].number}).pdf`);
        used.add(name);
        zip.append(Buffer.from(o.bytes), { name });
      });
    }
    await zip.finalize();
    CertificateIssue.updateMany({ _id: { $in: set.issues.map((i) => i._id) } }, { $inc: { downloads: 1 }, $set: { lastDownloadedAt: new Date() } }).catch(() => {});
    this.metrics?.business?.certificateDownloaded?.('zip');
  }

  // ------------------------------------------------------------- QR + poster

  async qrPng(actor, competitionId) {
    this.assertScope(actor, competitionId);
    const s = await this.ensureSettings(competitionId);
    const url = this.publicLink(s.publicCode);
    const png = await QRCode.toBuffer(url, { type: 'png', errorCorrectionLevel: 'M', margin: 2, width: 1024 });
    return { png, url, code: s.publicCode };
  }

  async posterPdf(actor, competitionId) {
    this.assertScope(actor, competitionId);
    const s = await this.ensureSettings(competitionId);
    const meet = await this._meet(competitionId);
    const url = this.publicLink(s.publicCode);
    const png = await QRCode.toBuffer(url, { type: 'png', errorCorrectionLevel: 'M', margin: 1, width: 1200 });
    const doc = await PDFDocument.create();
    const page = doc.addPage([595.28, 841.89]);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const ink = rgb(0.13, 0.12, 0.35);
    const centre = (text, y, size, font) => {
      const clean = String(text).replace(/[^\x20-\x7E]/g, ' ');
      let s2 = size;
      while (s2 > 10 && font.widthOfTextAtSize(clean, s2) > 520) s2 -= 1;
      page.drawText(clean, { x: (595.28 - font.widthOfTextAtSize(clean, s2)) / 2, y, size: s2, font, color: ink });
    };
    centre('Participation Certificates', 760, 34, bold);
    centre(meet.name, 722, 18, regular);
    const qr = await doc.embedPng(png);
    const side = 380;
    page.drawImage(qr, { x: (595.28 - side) / 2, y: 300, width: side, height: side });
    centre('Scan to view and download your certificate', 260, 20, bold);
    centre('Pick your team, then your name.', 232, 15, regular);
    centre(url.replace(/^https?:\/\//, ''), 190, 13, regular);
    centre('Certificates appear as scores are published.', 120, 12, regular);
    doc.setTitle(`Certificates QR - ${meet.name}`);
    return { bytes: await doc.save(), code: s.publicCode };
  }
}

function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Certificate';
}
function fileNameFor(issue) {
  return `Certificate - ${safeName(issue.snapshot?.fullName)}.pdf`;
}
/** RFC 6266 filename with an ASCII fallback. */
function contentDisposition(type, name) {
  const ascii = name.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, "'");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

module.exports = CertificateService;
module.exports.suggestCode = suggestCode;
module.exports.canonicalApparatus = canonicalApparatus;
module.exports.fileNameFor = fileNameFor;
module.exports.contentDisposition = contentDisposition;
module.exports.BINDINGS = BINDINGS;
module.exports.ZIP_MAX = ZIP_MAX;
