/**
 * Walk-in desk — an Admin or Super Admin registers a coach, their team and
 * their no-email players from a paper form on competition day.
 *
 * The desk is a set of steps, each of which reuses the path a coach would
 * have used themself, so the desk cannot let anything in that the coach's own
 * screens would refuse:
 *
 *   1. coach    — find by email, or create (the coach types their password
 *                 and the default player password at the desk);
 *   2. team     — the coach's team, created if they have none;
 *   3. meet     — a meet whose fee window is open now; the team is registered
 *                 for it and a DRAFT is opened;
 *   4. scan     — each page photo goes to the OCR sidecar, its rows land in
 *                 the draft (or the admin types rows in by hand);
 *   5. review   — the admin corrects every row; `check` recomputes ages,
 *                 eligible groups, squad room and duplicates on every change;
 *   6. submit   — resumable: each player is created and entered one by one,
 *                 progress written as it goes (see models/WalkInRegistration);
 *   7. pay      — the coach's own Razorpay checkout or discount code, with the
 *                 admin recorded as `recordedBy` on the transaction;
 *   8. slip     — Player IDs to hand to the coach.
 *
 * Admins act only on meets they are assigned to; a Super Admin on any.
 *
 * @module services/walk-in/walk-in.service
 */

const { NotFoundError, ValidationError, AuthorizationError, ConflictError, BusinessRuleError } = require('../../errors');
const {
  AGE_GROUPS_BY_GENDER,
  APPARATUS,
  ageCutoffYear,
  ageOnCutoff,
  lowestAgeGroup,
  eligibleAgeGroups,
  customAgeGroupsOf,
  isCustomAgeGroup,
  sortAgeGroups,
  ageGroupLabel,
} = require('../../config/cop-rules');
const {
  resolveFeeWindow, calculateTeamPaymentAmount, unpaidPlayers, paidPlayerIds, calculatePlayerFee, getLateFeePerPlayer,
} = require('../../config/payment.config');
const { requireReason } = require('../superadmin/correction.service');
const { mayActOnCompetition, isSuperAdmin } = require('../../utils/security/competition-access.util');
const { isCompetitionLocked, mayBypassCompetitionLock } = require('../../utils/security/competition-lock.util');
const { offeredApparatus } = require('../../utils/data/competition-apparatus.util');
const { effectiveTeamSize, isValidTeamSize } = require('../../utils/scoring/team-championship.util');
const { encrypt } = require('../../utils/security/data-encryption.util');
const { buildFormLayout, parseQrPayload } = require('../../utils/walk-in/form-layout.util');
const { matchKind } = require('../../utils/walk-in/player-match.util');
const { levelLabel, teamAtLevel, isOnTeam, rosterFilter } = require('../../utils/data/player-team.util');
const { renderFormPdf } = require('./form-pdf.service');

/** Names on the form are English capitals: the Player ID is built from a–z only. */
const NAME_PATTERN = /^[A-Z][A-Z' -]*[A-Z]$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CONSENT_AGE = 18;
const MAX_ROWS = 120;

/** 'Under12' → 'Under 12', for messages a person reads. */
const groupLabel = (group, custom = []) => ageGroupLabel(group, custom);

const idOf = (value) => (value?._id ?? value)?.toString?.() ?? null;
const sameId = (a, b) => Boolean(a) && Boolean(b) && idOf(a) === idOf(b);

/** "AARAV  patil" → "AARAV PATIL" — what the name rule is checked against. */
const tidyName = (value) => String(value || '').toUpperCase().replace(/\s+/g, ' ').trim();

/** "AARAV" → "Aarav", "D'SOUZA" → "D'Souza", "PATIL-RANE" → "Patil-Rane". */
const titleCase = (value) => tidyName(value).toLowerCase().replace(/(^|[ '-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());

/**
 * Stored names are HTML-escaped by the registration validators; a desk name
 * has to look the same or the duplicate check would not find it.
 */
const escapeName = (value) => String(value).replace(/'/g, '&#x27;');

/** "YYYY-MM-DD" → Date at UTC midnight, or null when not a real calendar date. */
function parseDate(value) {
  const match = DATE_PATTERN.exec(String(value || ''));
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date;
}

/** DD, MM, YYYY digit strings off the paper → "YYYY-MM-DD" or ''. */
function dateFromParts(day, month, year) {
  const d = String(day || '').replace(/\D/g, '');
  const m = String(month || '').replace(/\D/g, '');
  const y = String(year || '').replace(/\D/g, '');
  if (!d || !m || y.length !== 4) return '';
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  return parseDate(iso) ? iso : '';
}

class WalkInService {
  constructor({
    walkInRegistrationRepository,
    competitionRepository,
    coachRepository,
    teamRepository,
    playerRepository,
    adminRepository = null,
    authenticationService,
    coachService,
    coachPlayerService,
    teamReopenService = null,
    excelService = null,
    auditLogRepository = null,
    ocrClient,
    config,
    logger,
  }) {
    this.drafts = walkInRegistrationRepository;
    this.competitionRepository = competitionRepository;
    this.coachRepository = coachRepository;
    this.teamRepository = teamRepository;
    this.playerRepository = playerRepository;
    this.adminRepository = adminRepository;
    this.authenticationService = authenticationService;
    this.coachService = coachService;
    this.coachPlayerService = coachPlayerService;
    this.teamReopen = teamReopenService;
    this.excel = excelService;
    this.auditLogRepository = auditLogRepository;
    this.ocr = ocrClient;
    this.config = config;
    this.logger = logger;
  }

  // ── Access ────────────────────────────────────────────────────────────────

  /**
   * A coach using the paper form for their own team (step 4 of
   * docs/archive/team-per-level-plan.md), not an Admin at the desk. A coach acts only
   * on their own drafts, sees only their own team's children (and an exact
   * match they may take at a new level), and can never register "a different
   * child" over a child another team holds at this level.
   * @private
   */
  _isCoach(actor) {
    return actor?.userType === 'coach';
  }

  /** The desk's actor as the player-team rule records it. @private */
  _teamActor(actor) {
    if (this._isCoach(actor)) return { id: actor.id, type: 'coach' };
    return { id: actor.id, type: isSuperAdmin(actor.user, actor.userType) ? 'superadmin' : 'admin' };
  }

  /**
   * The meet, after checking this admin may act on it and it is not frozen.
   * @private
   */
  async _meetFor(actor, competitionId, { write = true } = {}) {
    // A coach's meet comes from their own session (the route checks it); the
    // admin scope below is for Admins.
    if (!this._isCoach(actor) && !mayActOnCompetition(actor.user, actor.userType, competitionId)) {
      throw new AuthorizationError('You are not assigned to this competition.');
    }
    const competition = await this.competitionRepository.findById(competitionId);
    if (!competition) throw new NotFoundError('Competition');
    if (write && !mayBypassCompetitionLock(actor.user, actor.userType) && isCompetitionLocked(competition)) {
      throw new BusinessRuleError('This competition has ended and can no longer be changed.');
    }
    return competition;
  }

  /** @private */
  async _draftFor(actor, draftId, { write = true } = {}) {
    const draft = await this.drafts.findById(draftId);
    if (!draft) throw new NotFoundError('Walk-in registration');
    // A coach never learns that someone else's draft exists.
    if (this._isCoach(actor) && !sameId(draft.coach, actor.id)) throw new NotFoundError('Walk-in registration');
    const competition = await this._meetFor(actor, draft.competition, { write });
    if (write && ['paid', 'cancelled'].includes(draft.status)) {
      throw new BusinessRuleError(`This registration is already ${draft.status}.`);
    }
    return { draft, competition };
  }

  // ── Step 3 list: meets taking entries now ────────────────────────────────

  /**
   * Meets whose fee window is open right now — the same window the coach's
   * own checkout enforces, so the desk never offers a meet it could not take
   * money for. Admins see only their own meets.
   */
  async listOpenMeets(actor, at = new Date()) {
    const all = await this.competitionRepository.find({ isDeleted: false }, { sort: { startDate: 1 } });
    return (all || [])
      .filter((meet) => mayActOnCompetition(actor.user, actor.userType, meet._id))
      .map((meet) => ({ meet, window: resolveFeeWindow(meet, at) }))
      .filter(({ window }) => window.canPay)
      .map(({ meet, window }) => ({
        _id: meet._id,
        name: meet.name,
        level: meet.level,
        place: meet.place,
        startDate: meet.startDate,
        endDate: meet.endDate,
        playerFee: meet.playerFee,
        lateFee: meet.lateFee || 0,
        feePhase: window.phase,
        isLate: window.isLate,
        lateFeePerPlayer: window.lateFeePerPlayer,
        maxTeamSize: meet.maxTeamSize || null,
        ageCutoffYear: ageCutoffYear(meet),
      }));
  }

  // ── Step 1: coach ─────────────────────────────────────────────────────────

  /** @private */
  _coachCard(coach, team) {
    return {
      _id: coach._id,
      firstName: coach.firstName,
      lastName: coach.lastName,
      email: coach.email,
      phone: coach.phone || null,
      isActive: coach.isActive !== false,
      hasDefaultPlayerPassword: Boolean(coach.playerDefaultPassword),
      team: team ? { _id: team._id, name: team.name } : null,
    };
  }

  /** @private */
  async _teamOf(coachId) {
    const [team] = await this.teamRepository.find({ coach: coachId, isActive: true }, { sort: { createdAt: -1 }, limit: 1 });
    return team || null;
  }

  /**
   * Find returning coaches by whatever the person at the desk can say: part of
   * their name, their email, their phone, or their team's name. Up to 10.
   * An empty list means "register a new coach".
   */
  async searchCoaches(query) {
    const q = String(query || '').trim();
    if (q.length < 2) return [];
    const literal = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const like = new RegExp(literal(q), 'i');
    const digits = q.replace(/\D/g, '');
    const or = [{ firstName: like }, { lastName: like }, { email: like }];
    // Phones are stored as typed ("+91 98765 43210"): match the digits in order.
    if (digits.length >= 4) or.push({ phone: new RegExp(digits.split('').join('\\D*')) });
    // "Ravi Kale" matches first + last name together.
    const [first, ...rest] = q.split(/\s+/);
    if (rest.length) {
      const starts = (v) => new RegExp(`^${literal(v)}`, 'i');
      or.push({ firstName: starts(first), lastName: starts(rest.join(' ')) });
    }
    const teams = await this.teamRepository.find({ name: like, isActive: true }, { limit: 10, select: 'coach' });
    const teamCoaches = (teams || []).map((t) => t.coach).filter(Boolean);
    if (teamCoaches.length) or.push({ _id: { $in: teamCoaches } });

    const coaches = await this.coachRepository.find({ $or: or }, {
      limit: 10, sort: { firstName: 1 }, select: '+playerDefaultPassword',
    });
    return Promise.all((coaches || []).map(async (c) => this._coachCard(c, await this._teamOf(c._id))));
  }

  /** Look a returning coach up by exact email. Null when there is none. */
  async findCoach(email) {
    const coach = await this.coachRepository.findByEmail(String(email || '').trim().toLowerCase(), {
      select: '+playerDefaultPassword',
    });
    if (!coach) return null;
    return this._coachCard(coach, await this._teamOf(coach._id));
  }

  /**
   * Create a coach account at the desk. The coach types both passwords
   * themself; neither is kept anywhere but on their account.
   */
  async createCoach(actor, { firstName, lastName, email, phone, password, playerDefaultPassword }) {
    const { user } = await this.authenticationService.register(
      { firstName, lastName, email, phone, password },
      'coach'
    );
    await this.coachRepository.updateById(user._id, {
      playerDefaultPassword: encrypt(playerDefaultPassword, this.config),
      playerDefaultPasswordSetAt: new Date(),
    });
    await this._audit(actor, 'WALK_IN_COACH_CREATED', 'coach', user._id, { email: user.email });
    const coach = await this.coachRepository.findById(user._id, { select: '+playerDefaultPassword' });
    return this._coachCard(coach, null);
  }

  /**
   * Set a returning coach's default player password at the desk. On their own
   * profile this needs their current password; here the coach is standing at
   * the desk and types the new one, and the admin is the second factor.
   */
  async setCoachDefaultPassword(actor, coachId, { playerDefaultPassword, phone }) {
    const coach = await this.coachRepository.findById(coachId);
    if (!coach) throw new NotFoundError('Coach');
    const updates = {
      playerDefaultPassword: encrypt(playerDefaultPassword, this.config),
      playerDefaultPasswordSetAt: new Date(),
    };
    if (phone && !coach.phone) updates.phone = phone;
    await this.coachRepository.updateById(coachId, updates);
    await this._audit(actor, 'WALK_IN_COACH_DEFAULT_PASSWORD_SET', 'coach', coachId);
    const fresh = await this.coachRepository.findById(coachId, { select: '+playerDefaultPassword' });
    return this._coachCard(fresh, await this._teamOf(coachId));
  }

  // ── Step 2: team ──────────────────────────────────────────────────────────

  async ensureTeam(actor, coachId, { name, description }) {
    const coach = await this.coachRepository.findById(coachId);
    if (!coach) throw new NotFoundError('Coach');
    const existing = await this._teamOf(coachId);
    if (existing) return { _id: existing._id, name: existing.name, created: false };
    const team = await this.coachService.createTeam(coachId, { name, ...(description ? { description } : {}) });
    await this._audit(actor, 'WALK_IN_TEAM_CREATED', 'team', team._id, { coach: String(coachId) });
    return { _id: team._id, name: team.name, created: true };
  }

  // ── Step 2b: the team's status, and unlocking a submitted team ──────────

  /**
   * Where the coach's team stands at this meet: not entered, open, or
   * submitted (paid). The desk shows the unlock card for a submitted team.
   */
  async teamStatus(actor, { competitionId, coachId }) {
    const competition = await this._meetFor(actor, competitionId, { write: false });
    const registration = (competition.registeredTeams || []).find((rt) => sameId(rt.coach, coachId));
    const window = resolveFeeWindow(competition);
    const base = { feeWindow: { canPay: window.canPay, isLate: Boolean(window.isLate), lateFeePerPlayer: window.lateFeePerPlayer || 0 } };
    if (!registration) return { ...base, registered: false, isSubmitted: false, reopened: false, players: 0, paidPlayers: 0, squad: [] };
    return {
      ...base,
      registered: true,
      isSubmitted: Boolean(registration.isSubmitted),
      reopened: !registration.isSubmitted && (registration.paidEntries || []).length > 0,
      paymentStatus: registration.paymentStatus || null,
      paymentAmount: registration.paymentAmount ?? null,
      players: (registration.players || []).length,
      paidPlayers: (registration.paidEntries || []).length,
      squad: await this._squad(registration, new Set()),
    };
  }

  /**
   * Unlock a submitted team at the desk (owner, 2026-11-21: Admins too, on
   * the meets they are assigned to). Everyone already paid for is recorded
   * as paid, so only players added now are charged. Recorded in History.
   */
  async unlockTeam(actor, { competitionId, coachId, reason }) {
    if (this._isCoach(actor)) throw new AuthorizationError('Only the competition office can unlock a team.');
    const why = requireReason(reason);
    const competition = await this._meetFor(actor, competitionId);
    if (!resolveFeeWindow(competition).canPay) {
      throw new BusinessRuleError('This competition is not taking entries right now, so the team cannot be unlocked to add players.');
    }
    const registration = (competition.registeredTeams || []).find((rt) => sameId(rt.coach, coachId));
    if (!registration) throw new NotFoundError('This coach\'s team entry');
    if (!registration.isSubmitted) throw new ConflictError('This team is already open.', { reason: 'NOT_SUBMITTED' });

    const result = await this.teamReopen.reopenTeam(
      { id: actor.id, type: this._teamActor(actor).type, name: actor.user?.name },
      { meet: competition, coachId, reason: why, via: 'walk-in-desk' }
    );
    // A form that took this team's earlier payment is finished; the next one starts fresh.
    await this.drafts.model.updateMany(
      { competition: competitionId, coach: coachId, status: 'submitted' },
      { $set: { status: 'paid', paidAt: new Date() } }
    );
    await this._audit(actor, 'WALK_IN_TEAM_UNLOCKED', 'competition', competitionId, {
      coach: String(coachId), team: String(idOf(registration.team)), paidPlayers: result.paidPlayers, reason: why,
    });
    return { ...result, status: await this.teamStatus(actor, { competitionId, coachId }) };
  }

  /**
   * The squad as entered, by name, each marked paid or not. `skip` holds
   * the players this form itself entered (they are on the form's rows).
   * @private
   */
  async _squad(registration, skip) {
    const entries = (registration?.players || []).filter((e) => e.player && !skip.has(idOf(e.player)));
    if (!entries.length) return [];
    const paid = paidPlayerIds(registration.paidEntries || []);
    const people = await this.playerRepository.find({ _id: { $in: entries.map((e) => idOf(e.player)) } }, { select: 'firstName lastName loginId' });
    const byId = new Map((people || []).map((p) => [String(p._id), p]));
    return entries.map((e) => {
      const p = byId.get(idOf(e.player));
      return {
        _id: idOf(e.player),
        name: p ? [p.firstName, p.lastName].filter(Boolean).join(' ').replace(/&#x27;/gi, "'") : 'Player',
        loginId: p?.loginId || null,
        gender: e.gender,
        ageGroup: e.ageGroup,
        paid: paid.has(idOf(e.player)),
      };
    });
  }

  /** What the coach owes now: the unpaid players' fees, plus the late fee each. @private */
  _feeBreakdown(registration, competition) {
    if (!registration) return null;
    const owing = unpaidPlayers(registration.players || [], registration.paidEntries || []);
    let late = 0;
    try { late = getLateFeePerPlayer(competition, new Date()) || 0; } catch { late = 0; }
    const entryFees = owing.reduce((sum, e) => { try { return sum + calculatePlayerFee(e, competition); } catch { return sum; } }, 0);
    return {
      newPlayers: owing.length,
      paidPlayers: (registration.paidEntries || []).length,
      entryFees,
      lateFeePerPlayer: late,
      lateFeeTotal: late * owing.length,
      total: entryFees + late * owing.length,
    };
  }

  // ── Excel ─────────────────────────────────────────────────────────────────

  async excelTemplate() {
    return this.excel.template();
  }

  /** Read a filled template without saving anything (the coach step's "Fill from Excel"). */
  async parseExcel(actor, buffer) {
    const parsed = await this.excel.parse(buffer);
    const existingCoach = parsed.coach.email ? await this.findCoach(parsed.coach.email) : null;
    return { ...parsed, existingCoach };
  }

  /**
   * Add a filled template's players to the draft. Rows go through the same
   * review as a scanned page; nothing is created here. A row already on the
   * form (same name and date of birth) is skipped, so uploading the same
   * file twice adds nobody twice.
   */
  async importExcel(actor, draftId, buffer, { fileName } = {}) {
    const { draft, competition } = await this._draftFor(actor, draftId);
    if (draft.status !== 'draft') throw new BusinessRuleError('This form is already submitted.');
    this._refuseIfSquadSubmitted(actor, draft, competition);
    const parsed = await this.excel.parse(buffer);
    const key = (r) => `${tidyName(r.firstName)}|${tidyName(r.lastName)}|${r.dateOfBirth || r.dobRaw || ''}`;
    const have = new Set(draft.rows.map(key));
    const fresh = [];
    let skipped = 0;
    for (const row of parsed.rows) {
      if (have.has(key(row))) { skipped += 1; continue; }
      have.add(key(row));
      let { ageGroup } = row;
      // No age group written: the youngest one the player may enter.
      if (!ageGroup && row.gender && row.dateOfBirth) {
        const dob = parseDate(row.dateOfBirth);
        if (dob) ageGroup = lowestAgeGroup(ageOnCutoff(dob, ageCutoffYear(competition)), row.gender) || null;
      }
      fresh.push({
        source: 'excel',
        excelRow: row.excelRow,
        firstName: row.firstName,
        lastName: row.lastName,
        dateOfBirth: row.dateOfBirth,
        dobRaw: row.dobRaw,
        gender: row.gender,
        writtenAgeGroup: row.ageGroup,
        ageGroup,
        apparatus: row.apparatus,
      });
    }
    if (draft.rows.length + fresh.length > MAX_ROWS) {
      throw new ValidationError(`A form holds at most ${MAX_ROWS} players; this file would make ${draft.rows.length + fresh.length}.`);
    }
    const name = String(fileName || 'players.xlsx').replace(/[^\w .()-]/g, '').slice(0, 120);
    await this.drafts.updateById(draftId, {
      rows: [...draft.rows, ...fresh],
      imports: [...(draft.imports || []), { kind: 'excel', fileName: name, rows: fresh.length, at: new Date() }],
    });
    await this._audit(actor, 'WALK_IN_EXCEL_IMPORTED', 'competition', draft.competition, {
      draft: String(draftId), rows: fresh.length, skipped, fileName: name,
    });
    return { draft: await this.view(actor, draftId), added: fresh.length, skipped, errors: parsed.errors };
  }

  /** The coach's default player password, for the coach to read at the desk. */
  async coachDefaultPassword(actor, coachId) {
    const coach = await this.coachRepository.findById(coachId);
    if (!coach) throw new NotFoundError('Coach');
    const result = await this.coachPlayerService.getDefaultPassword(coachId);
    await this._audit(actor, 'WALK_IN_DEFAULT_PASSWORD_VIEWED', 'coach', coachId);
    return result;
  }

  // ── Step 3: open a draft ──────────────────────────────────────────────────

  /**
   * Register the coach's team for the meet (if it is not already) and open a
   * draft — or return the coach's open draft for that meet, so a second visit
   * to the desk resumes instead of starting over.
   */
  async openDraft(actor, { competitionId, coachId }) {
    if (this._isCoach(actor)) coachId = actor.id;
    const competition = await this._meetFor(actor, competitionId);
    // The desk takes money on the spot, so it needs the fee window open; a
    // coach pays later from their dashboard, exactly as with Add Player.
    if (!this._isCoach(actor) && !resolveFeeWindow(competition).canPay) {
      throw new BusinessRuleError('This competition is not taking entries right now.');
    }
    const coach = await this.coachRepository.findById(coachId);
    if (!coach) throw new NotFoundError('Coach');
    const team = await this._teamOf(coachId);
    if (!team) throw new ValidationError('Create the coach\'s team first');

    const registration = (competition.registeredTeams || []).find((rt) => sameId(rt.coach, coachId));
    if (registration?.isSubmitted) {
      throw new ConflictError(this._isCoach(actor)
        ? 'Your squad for this competition is already submitted. Register Player still creates Player IDs; contact the competition office to add them to the squad.'
        : 'This coach\'s team is already submitted for this competition. Unlock it to add players.',
      this._isCoach(actor) ? {} : { reason: 'TEAM_SUBMITTED' });
    }
    if (!registration) {
      // An admin at the desk is the invitation; a coach's own paper form is not.
      await this.coachService.registerTeamForCompetition(team._id, competitionId, coachId, { byDesk: !this._isCoach(actor) });
    }

    const [open] = await this.drafts.find(
      { competition: competitionId, coach: coachId, status: { $in: ['draft', 'submitted'] } },
      { sort: { updatedAt: -1 }, limit: 1 }
    );
    if (open) return this.view(actor, open._id);

    const draft = await this.drafts.create({
      competition: competitionId,
      coach: coachId,
      team: team._id,
      createdBy: actor.id,
    });
    await this._audit(actor, 'WALK_IN_DRAFT_OPENED', 'competition', competitionId, { coach: String(coachId), draft: String(draft._id) });
    return this.view(actor, draft._id);
  }

  /**
   * The coach's own unfinished form for this meet, or null — the paper-form
   * page asks this on load, so a visit never opens a draft by itself.
   */
  async currentDraft(actor, competitionId) {
    await this._meetFor(actor, competitionId, { write: false });
    const [open] = await this.drafts.find(
      { competition: competitionId, coach: actor.id, status: { $in: ['draft', 'submitted'] } },
      { sort: { updatedAt: -1 }, limit: 1 }
    );
    return open ? this.view(actor, open._id) : null;
  }

  /**
   * The paper-form page's load: the coach's unfinished form, and whether their
   * squad is already submitted (paid) — then the page offers no scanning.
   */
  async coachPaperForm(actor, competitionId) {
    const competition = await this._meetFor(actor, competitionId, { write: false });
    return {
      draft: await this.currentDraft(actor, competitionId),
      squadSubmitted: this._squadSubmitted(competition, actor.id),
    };
  }

  _squadSubmitted(competition, coachId) {
    const registration = (competition.registeredTeams || []).find((rt) => sameId(rt.coach, coachId));
    return Boolean(registration?.isSubmitted);
  }

  /** Once the squad is paid nothing more can join it, so a form stops taking rows. */
  _refuseIfSquadSubmitted(actor, draft, competition) {
    if (!this._squadSubmitted(competition, draft.coach)) return;
    throw new ConflictError(this._isCoach(actor)
      ? 'Your squad for this competition is already submitted. Contact the competition office to add players to it.'
      : 'This coach\'s team is already submitted for this competition.');
  }

  /** Every unfinished draft at a meet, newest first — the desk's resume list. */
  async listDrafts(actor, competitionId) {
    const competition = await this._meetFor(actor, competitionId, { write: false });
    const paidCoaches = new Set((competition.registeredTeams || []).filter((rt) => rt.isSubmitted).map((rt) => idOf(rt.coach)));
    // A form the coach paid for from their own dashboard is done, not "awaiting payment".
    await this.drafts.model.updateMany(
      { competition: competitionId, status: 'submitted', coach: { $in: [...paidCoaches] } },
      { $set: { status: 'paid', paidAt: new Date() } }
    );
    const drafts = await this.drafts.find(
      { competition: competitionId, status: { $in: ['draft', 'submitted'] }, ...(this._isCoach(actor) ? { coach: actor.id } : {}) },
      { sort: { updatedAt: -1 }, populate: [{ path: 'coach', select: 'firstName lastName email' }, { path: 'team', select: 'name' }] }
    );
    return (drafts || []).map((d) => ({
      _id: d._id,
      status: d.status,
      coach: d.coach ? { _id: d.coach._id, name: [d.coach.firstName, d.coach.lastName].filter(Boolean).join(' '), email: d.coach.email } : null,
      team: d.team ? { _id: d.team._id, name: d.team.name } : null,
      rows: d.rows?.length || 0,
      updatedAt: d.updatedAt,
    }));
  }

  async cancelDraft(actor, draftId) {
    const { draft } = await this._draftFor(actor, draftId);
    if (draft.rows.some((row) => row.player)) {
      throw new BusinessRuleError('Players from this form are already registered; it cannot be cancelled. Finish it, or remove the players from the coach\'s entry.');
    }
    await this.drafts.updateById(draftId, { status: 'cancelled' });
    await this._audit(actor, 'WALK_IN_DRAFT_CANCELLED', 'competition', draft.competition, { draft: String(draftId) });
    return { cancelled: true };
  }

  // ── The form ──────────────────────────────────────────────────────────────

  /** The one form, the same for every competition (utils/walk-in/form-layout). */
  async formPdf() {
    return { pdf: await renderFormPdf() };
  }

  // ── Step 4: OCR ───────────────────────────────────────────────────────────

  async ocrStatus() {
    return this.ocr ? this.ocr.health() : { enabled: false, healthy: false };
  }

  /**
   * Read one page photo into the draft. Rows from an earlier scan of the same
   * page are replaced (a re-take), unless their player already exists.
   *
   * @returns {Promise<{draft: Object, page: number, crops: Object}>} crops are
   *   row images keyed by draft row id, for the review screen only — never stored
   */
  async scanPage(actor, draftId, image, { pageHint } = {}) {
    const { draft, competition } = await this._draftFor(actor, draftId);
    if (draft.status !== 'draft') throw new BusinessRuleError('This form is already submitted.');
    this._refuseIfSquadSubmitted(actor, draft, competition);
    if (!Buffer.isBuffer(image) || image.length === 0) throw new ValidationError('Attach a photo of the form page');

    const layout = buildFormLayout();
    const reading = await this.ocr.readPage(image, layout.pages, { pageHint });

    const qr = parseQrPayload(reading?.qr?.text);
    if (qr && !qr.current) {
      throw new BusinessRuleError('This is an older version of the walk-in form. Print the current form (Print blank form) and copy the players onto it, or type them in.');
    }
    const pageNo = Number(reading?.page) || qr?.page || Number(pageHint) || null;
    const page = layout.pages.find((p) => p.page === pageNo);
    if (!page) {
      throw new BusinessRuleError('Could not tell which page this is. Choose the page number and photograph it again.');
    }
    const sections = new Map(page.sections.map((s) => [s.key, s]));

    const read = (reading.rows || [])
      .filter((row) => sections.has(row.section) && !row.empty)
      .slice(0, MAX_ROWS);

    const kept = draft.rows.filter((row) => row.page !== pageNo || row.player);
    const keptKeys = new Set(kept.filter((r) => r.page === pageNo).map((r) => `${r.writtenAgeGroup}:${r.gender}:${r.rowNo}`));
    const fresh = read
      .map((row) => {
        const section = sections.get(row.section);
        const fields = row.fields || {};
        const dob = dateFromParts(fields.dobDay?.text, fields.dobMonth?.text, fields.dobYear?.text);
        const raw = [fields.dobDay?.text, fields.dobMonth?.text, fields.dobYear?.text].map((v) => v || '').join('/');
        const conf = (f) => (typeof f?.confidence === 'number' ? Math.round(f.confidence * 1000) / 1000 : undefined);
        return {
          source: 'ocr',
          page: pageNo,
          rowNo: row.rowNo,
          firstName: tidyName(fields.firstName?.text),
          lastName: tidyName(fields.lastName?.text),
          dateOfBirth: dob,
          dobRaw: dob ? '' : raw,
          gender: section.gender,
          writtenAgeGroup: section.ageGroup,
          ageGroup: section.ageGroup,
          apparatus: (row.ticks || []).filter((t) => t.checked && APPARATUS.includes(t.apparatus)).map((t) => t.apparatus),
          confidence: {
            firstName: conf(fields.firstName),
            lastName: conf(fields.lastName),
            dateOfBirth: Math.min(...['dobDay', 'dobMonth', 'dobYear'].map((k) => conf(fields[k]) ?? 1)),
          },
          _crop: row.crop || null,
        };
      })
      .filter((row) => !keptKeys.has(`${row.writtenAgeGroup}:${row.gender}:${row.rowNo}`));

    const rows = [...kept, ...fresh.map(({ _crop, ...row }) => row)];
    const scans = [...(draft.scans || []).filter((s) => s.page !== pageNo), {
      page: pageNo, pages: page.pages, at: new Date(), seconds: Number(reading.seconds) || undefined,
    }];
    const saved = await this.drafts.updateById(draftId, { rows, scans });

    // Pair each new row with its crop by position on the page.
    const crops = {};
    for (const row of saved.rows) {
      if (row.page !== pageNo) continue;
      const match = fresh.find((f) => f.rowNo === row.rowNo && f.writtenAgeGroup === row.writtenAgeGroup && f.gender === row.gender);
      if (match?._crop) crops[String(row._id)] = match._crop;
    }

    await this._audit(actor, 'WALK_IN_PAGE_SCANNED', 'competition', draft.competition, {
      draft: String(draftId), page: pageNo, rows: fresh.length,
    });
    return { draft: await this.view(actor, draftId), page: pageNo, qrRead: Boolean(qr), crops };
  }

  // ── Step 5: review ────────────────────────────────────────────────────────

  /**
   * Replace the draft's rows with the review grid's. Rows whose player already
   * exists are kept exactly as they are — the grid shows them read-only.
   */
  async saveRows(actor, draftId, { rows, guardianConsent }) {
    const { draft, competition } = await this._draftFor(actor, draftId);
    if (draft.status !== 'draft') throw new BusinessRuleError('This form is already submitted.');
    this._refuseIfSquadSubmitted(actor, draft, competition);
    if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new ValidationError(`Send between 0 and ${MAX_ROWS} rows`);

    const locked = new Map(draft.rows.filter((r) => r.player).map((r) => [String(r._id), r]));
    const next = rows.map((row) => {
      const id = row._id ? String(row._id) : null;
      if (id && locked.has(id)) return locked.get(id);
      const known = id ? draft.rows.find((r) => String(r._id) === id) : null;
      return {
        ...(known ? { _id: known._id } : {}),
        source: known?.source || 'manual',
        ...(known?.excelRow ? { excelRow: known.excelRow } : {}),
        page: known?.page ?? null,
        rowNo: known?.rowNo ?? null,
        confidence: known?.confidence,
        // An Excel row keeps what its file said, even "nothing".
        writtenAgeGroup: known?.source === 'excel' ? (known.writtenAgeGroup ?? null) : (known?.writtenAgeGroup ?? (row.ageGroup || null)),
        firstName: tidyName(row.firstName),
        lastName: tidyName(row.lastName),
        dateOfBirth: String(row.dateOfBirth || '').trim(),
        dobRaw: known?.dobRaw || '',
        gender: AGE_GROUPS_BY_GENDER[row.gender] ? row.gender : null,
        ageGroup: row.ageGroup || null,
        apparatus: (Array.isArray(row.apparatus) ? row.apparatus : []).filter((a) => APPARATUS.includes(a)),
        confirmDuplicate: row.confirmDuplicate === true,
        matchChoice: ['existing', 'new'].includes(row.matchChoice) ? row.matchChoice : null,
        matchPlayer: row.matchChoice === 'existing' && row.matchPlayer ? row.matchPlayer : null,
      };
    });
    // A locked row the client dropped is put back: it cannot be un-registered from here.
    for (const [id, row] of locked) if (!next.some((r) => String(r._id) === id)) next.push(row);

    await this.drafts.updateById(draftId, {
      rows: next,
      ...(typeof guardianConsent === 'boolean' ? { guardianConsent } : {}),
    });
    return this.view(actor, draftId);
  }

  /**
   * The draft as the desk shows it: every row with its age, the groups it may
   * enter, and what is wrong with it.
   */
  async view(actor, draftId) {
    const draft = await this.drafts.findById(draftId, {
      populate: [
        { path: 'coach', select: 'firstName lastName email phone' },
        { path: 'team', select: 'name' },
      ],
    });
    if (!draft) throw new NotFoundError('Walk-in registration');
    if (this._isCoach(actor) && !sameId(draft.coach?._id ?? draft.coach, actor.id)) throw new NotFoundError('Walk-in registration');
    const competition = await this._meetFor(actor, draft.competition, { write: false });
    const checked = await this._check(draft, competition, { coach: this._isCoach(actor) });
    const registration = (competition.registeredTeams || []).find((rt) => sameId(rt.coach, draft.coach));
    if (draft.status === 'submitted' && registration?.isSubmitted) {
      // Paid from the coach's own dashboard (Pay Fees): the form is finished.
      await this.drafts.updateById(draft._id, { status: 'paid', paidAt: new Date() });
      draft.status = 'paid';
    }
    const window = resolveFeeWindow(competition);

    return {
      _id: draft._id,
      status: draft.status,
      guardianConsent: draft.guardianConsent,
      coach: draft.coach ? {
        _id: draft.coach._id,
        name: [draft.coach.firstName, draft.coach.lastName].filter(Boolean).join(' '),
        email: draft.coach.email,
        phone: draft.coach.phone || null,
      } : null,
      team: draft.team ? { _id: draft.team._id, name: draft.team.name } : null,
      competition: {
        _id: competition._id,
        name: competition.name,
        place: competition.place,
        startDate: competition.startDate,
        endDate: competition.endDate,
        ageCutoffYear: checked.cutoffYear,
        maxTeamSize: competition.maxTeamSize || null,
        playerFee: competition.playerFee,
        feePhase: window.phase,
        lateFeePerPlayer: window.lateFeePerPlayer,
        sections: checked.sections,
        // The meet's own age groups, so the desk can name them and apply their range.
        customAgeGroups: customAgeGroupsOf(competition),
        formPages: buildFormLayout().pages.map((p) => ({
          page: p.page,
          sections: p.sections.map((s) => s.key),
        })),
      },
      scans: draft.scans || [],
      rows: checked.rows,
      blocking: checked.blocking,
      registration: registration ? {
        players: registration.players?.length || 0,
        isSubmitted: Boolean(registration.isSubmitted),
        paymentStatus: registration.paymentStatus,
        paymentAmount: registration.paymentAmount ?? null,
        paymentId: registration.paymentId || null,
        // Players already paid for (a team the Super Admin reopened) are not
        // charged again, exactly as the checkout prices it (owner, 2026-11-17).
        amountDue: registration.isSubmitted ? 0 : calculateTeamPaymentAmount(registration.players || [], competition, new Date(), registration.paidEntries || []),
        paidPlayers: (registration.paidEntries || []).length,
        reopened: !registration.isSubmitted && (registration.paidEntries || []).length > 0,
        fees: registration.isSubmitted ? null : this._feeBreakdown(registration, competition),
      } : null,
      // Players already in the squad before this form, shown read-only.
      squad: registration ? await this._squad(registration, new Set((draft.rows || []).map((r) => idOf(r.player)).filter(Boolean))) : [],
      imports: draft.imports || [],
      submittedAt: draft.submittedAt || null,
      paidAt: draft.paidAt || null,
    };
  }

  /**
   * Every rule a row must pass, in one place, used by `view` and `submit`.
   * @private
   */
  async _check(draft, competition, { coach = false } = {}) {
    const cutoffYear = ageCutoffYear(competition);
    const types = competition.competitionTypes?.length ? competition.competitionTypes : ['competition_1'];
    const configured = (competition.ageGroups || []).map((g) => `${g.gender}:${g.ageGroup}`);
    const custom = customAgeGroupsOf(competition);
    // COP brackets the gender plays, plus the meet's custom groups switched on
    // for it (owner, 2026-11-15), in age order.
    const offeredGroups = (gender) => sortAgeGroups([
      ...(AGE_GROUPS_BY_GENDER[gender] || []).filter((group) => configured.length === 0 || configured.includes(`${gender}:${group}`)),
      ...custom.map((d) => d.key).filter((key) => configured.includes(`${gender}:${key}`)),
    ], custom);
    const offeredApp = (gender) => [...new Set(types.flatMap((t) => offeredApparatus(competition, t, gender)))];

    const sections = ['Male', 'Female'].map((gender) => ({
      gender, ageGroups: offeredGroups(gender), apparatus: offeredApp(gender),
    }));

    const registration = (competition.registeredTeams || []).find((rt) => sameId(rt.coach, draft.coach));
    const entries = registration?.players || [];
    const cap = isValidTeamSize(competition.maxTeamSize) ? Number(competition.maxTeamSize) : null;

    // Everyone already on the coach's team: compared against each row in full,
    // so a misread name AND date still finds them (utils/walk-in/player-match).
    const teamPlayers = await this.playerRepository.find(rosterFilter(idOf(draft.team)), { select: 'firstName lastName dateOfBirth loginId gender team levelTeams' });
    const duplicateKeys = new Map();
    const linkedIds = new Set();
    const rows = [];
    let blocking = 0;
    const squadCount = new Map();
    for (const entry of entries) {
      const key = `${entry.gender}:${entry.ageGroup}`;
      squadCount.set(key, (squadCount.get(key) || 0) + 1);
    }

    for (const row of draft.rows || []) {
      const issues = [];
      const add = (field, level, message) => issues.push({ field, level, message });
      let matches = [];
      let link = { state: 'none' };
      const firstName = tidyName(row.firstName);
      const lastName = tidyName(row.lastName);
      const dob = parseDate(row.dateOfBirth);
      const age = dob ? ageOnCutoff(dob, cutoffYear) : null;
      const gender = AGE_GROUPS_BY_GENDER[row.gender] ? row.gender : null;
      const lowest = gender && age !== null ? lowestAgeGroup(age, gender) : null;
      const eligible = gender && age !== null ? eligibleAgeGroups(age, gender, offeredGroups(gender), custom) : [];

      if (!row.player) {
        for (const [field, value] of [['firstName', firstName], ['lastName', lastName]]) {
          if (!value) add(field, 'error', 'Required');
          else if (value.length < 2 || value.length > 50) add(field, 'error', 'Must be 2 to 50 letters');
          else if (!NAME_PATTERN.test(value)) add(field, 'error', 'English letters A–Z only (space, hyphen and apostrophe allowed)');
        }
        if (!row.dateOfBirth) add('dateOfBirth', 'error', row.dobRaw ? `Could not read "${row.dobRaw}" as a date` : 'Required');
        else if (!dob) add('dateOfBirth', 'error', 'Not a real date');
        else if (dob > new Date()) add('dateOfBirth', 'error', 'Date of birth is in the future');
        else if (age !== null && age < 3) add('dateOfBirth', 'error', `Player would be ${age} — check the year`);

        if (!gender) add('gender', 'error', 'Required');

        if (gender && age !== null && age >= 0) {
          if (!lowest) add('ageGroup', 'error', 'No age group fits this player');
          else if (eligible.length === 0) add('ageGroup', 'error', 'This competition runs no age group this player may enter');
          else if (!row.ageGroup) add('ageGroup', 'error', 'Choose an age group');
          else if (!offeredGroups(gender).includes(row.ageGroup)) add('ageGroup', 'error', 'This competition does not run that age group');
          else if (!eligible.includes(row.ageGroup)) {
            const def = custom.find((d) => d.key === row.ageGroup);
            const why = def && Number.isFinite(def.minAge) && def.minAge !== null && age < def.minAge ? 'Too young' : 'Too old';
            add('ageGroup', 'error', `${why} for ${groupLabel(row.ageGroup, custom)} — choose ${groupLabel(eligible[0], custom)}${eligible.length > 1 ? ' or another group they fit' : ''}`);
          } else if (row.ageGroup !== lowest && !isCustomAgeGroup(row.ageGroup)) add('ageGroup', 'info', `Playing up — their own group is ${groupLabel(lowest)}.`);
        }

        const offered = gender ? offeredApp(gender) : [];
        const chosen = row.apparatus || [];
        if (offered.length > 0 && chosen.length === 0) add('apparatus', 'error', 'Tick at least one apparatus');
        const notOffered = chosen.filter((a) => !offered.includes(a));
        if (gender && notOffered.length) add('apparatus', 'error', `Not offered for ${gender === 'Male' ? 'boys' : 'girls'}: ${notOffered.join(', ')}`);

        if (gender && row.ageGroup && cap) {
          const key = `${gender}:${row.ageGroup}`;
          const count = (squadCount.get(key) || 0) + 1;
          squadCount.set(key, count);
          if (count > cap) add('ageGroup', 'error', `Squad full: at most ${cap} per age group`);
        }

        if (firstName && lastName && dob) {
          const key = `${firstName}|${lastName}|${row.dateOfBirth}`;
          if (duplicateKeys.has(key)) add('firstName', 'error', `Same player as row ${duplicateKeys.get(key)} on this form`);
          else duplicateKeys.set(key, rows.length + 1);
        }

        // Does this child already have a Player ID? Never give them a second one.
        matches = firstName && lastName ? await this._matchesFor(row, draft, competition, teamPlayers) : [];
        // A coach sees their own team's children, and an exact match (same
        // name AND date of birth) they may take at a level where the child has
        // no team. Guesses about other teams' children are never shown.
        if (coach) matches = matches.filter((m) => m.sameTeam || m.kind === 'exact');
        link = this._resolveMatch(row, matches);
        const level = levelLabel(competition.level);
        const heldExact = matches.find((m) => m.kind === 'exact' && m.heldElsewhere);
        if (coach && heldExact && link.state !== 'linked') {
          add('match', 'error', `${heldExact.name} (${heldExact.loginId}) is registered with ${heldExact.heldAt.name} for ${level}. If this is a different child, ask the competition admin to register them.`);
        }
        if (link.state === 'linked') {
          const m = link.match;
          if (m.heldElsewhere) add('match', 'error', `${m.name} (${m.loginId}) is registered with ${m.heldAt.name} for ${level}. A player's team is final for each level — choose “a different child” only if this is someone else.`);
          else if (m.enteredFor === 'this-team') add('match', 'error', `${m.name} (${m.loginId}) is already entered in this competition for this team`);
          else if (m.enteredFor) add('match', 'error', `${m.name} (${m.loginId}) is already entered in this competition for ${m.enteredFor}`);
          else if (linkedIds.has(String(m._id))) add('match', 'error', `${m.loginId} is already used by another row on this form`);
          else if (m.gender && gender && m.gender !== gender) add('match', 'error', `${m.loginId} is registered as ${m.gender === 'Male' ? 'a boy' : 'a girl'} — check the gender or choose "a different child"`);
          else {
            add('match', 'info', `Will use the existing Player ID ${m.loginId}${link.auto ? ' (same name and date of birth)' : ''}`);
            // Never a move: a child with another team keeps it where it holds
            // them and becomes this team's only at this level, where they have none.
            if (!m.heldAt && m.team && !m.sameTeam) add('match', 'warning', `${m.name} becomes this team's for ${level}; they stay with ${m.team} at the levels where they are registered with them`);
          }
          linkedIds.add(String(m._id));
        } else if (link.state === 'choose') {
          add('match', 'error', matches.some((m) => m.kind === 'exact')
            ? 'This child already has a Player ID. Choose the existing player, or “a different child”.'
            : 'This may be a child who already has a Player ID (the photo may be misread). Choose one.');
        } else if (link.state === 'new' && matches.some((m) => m.kind === 'exact')) {
          const taken = matches.find((m) => m.kind === 'exact' && m.heldElsewhere);
          add('match', 'warning', taken
            ? `Registered as a different child from ${taken.name} (${taken.heldAt.name}, ${level}) — a new Player ID`
            : 'Registered as a different child from the existing player with this name and date of birth');
        }
      }

      const errors = issues.filter((i) => i.level === 'error').length;
      blocking += errors;
      rows.push({
        _id: row._id,
        source: row.source,
        excelRow: row.excelRow ?? null,
        page: row.page ?? null,
        rowNo: row.rowNo ?? null,
        firstName,
        lastName,
        dateOfBirth: row.dateOfBirth || '',
        dobRaw: row.dobRaw || '',
        gender,
        writtenAgeGroup: row.writtenAgeGroup || null,
        ageGroup: row.ageGroup || null,
        apparatus: row.apparatus || [],
        confidence: row.confidence || {},
        confirmDuplicate: Boolean(row.confirmDuplicate),
        matchChoice: row.matchChoice || (row.confirmDuplicate ? 'new' : null),
        matchPlayer: row.matchPlayer || null,
        matches: matches.map(({ enteredFor, ...m }) => ({ ...m, enteredHere: Boolean(enteredFor) })),
        // The player this row will use: chosen by the admin, or picked by the desk.
        linkedPlayer: link.state === 'linked'
          ? { _id: link.match._id, loginId: link.match.loginId, name: link.match.name, auto: Boolean(link.auto) }
          : null,
        age,
        lowestAgeGroup: lowest,
        eligibleAgeGroups: eligible,
        player: row.player || null,
        loginId: row.loginId || null,
        entered: Boolean(row.entered),
        issues,
      });
    }

    const needsConsent = rows.some((r) => !r.player && !r.linkedPlayer && r.dateOfBirth && parseDate(r.dateOfBirth)
      && (Date.now() - parseDate(r.dateOfBirth).getTime()) < CONSENT_AGE * 365.25 * 24 * 3600 * 1000);
    if (needsConsent && !draft.guardianConsent) blocking += 1;

    return { cutoffYear, sections, rows, blocking, needsConsent };
  }

  /**
   * Players who may be the child on this row: everyone on the coach's team,
   * plus anyone in the database with the same date of birth or the same name.
   * Each is classified by utils/walk-in/player-match; non-matches are dropped.
   * @private
   */
  async _matchesFor(row, draft, competition, teamPlayers) {
    const found = new Map();
    const consider = (p) => { if (p && !found.has(String(p._id))) found.set(String(p._id), p); };
    (teamPlayers || []).forEach(consider);

    const literal = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const dob = parseDate(row.dateOfBirth);
    const or = [{
      firstName: new RegExp(`^${literal(escapeName(titleCase(row.firstName)))}$`, 'i'),
      lastName: new RegExp(`^${literal(escapeName(titleCase(row.lastName)))}$`, 'i'),
    }];
    if (dob) or.push({ dateOfBirth: { $gte: dob, $lt: new Date(dob.getTime() + 24 * 3600 * 1000) } });
    const others = await this.playerRepository.find({ $or: or }, { limit: 25, select: 'firstName lastName dateOfBirth loginId gender team levelTeams' });
    (others || []).forEach(consider);

    const level = competition.level;
    const teamIds = [...new Set([...found.values()]
      .flatMap((p) => [idOf(p.team), level ? teamAtLevel(p, level) : null]).filter(Boolean))];
    const teams = teamIds.length ? await this.teamRepository.find({ _id: { $in: teamIds } }, { select: 'name' }) : [];
    const teamName = new Map((teams || []).map((t) => [String(t._id), t.name]));
    // Which team, if any, already entered this player in THIS meet.
    const enteredBy = new Map();
    for (const rt of competition.registeredTeams || []) {
      for (const e of rt.players || []) {
        if (e.player) enteredBy.set(String(e.player), sameId(rt.coach, draft.coach) ? 'this-team' : (teamName.get(idOf(rt.team)) || 'another team'));
      }
    }

    const rank = { exact: 0, close: 1 };
    return [...found.values()]
      .map((p) => ({ p, kind: matchKind(row, p) }))
      .filter(({ kind }) => kind)
      .map(({ p, kind }) => ({
        _id: p._id,
        loginId: p.loginId,
        name: [p.firstName, p.lastName].filter(Boolean).join(' ').replace(/&#x27;/gi, "'"),
        dateOfBirth: p.dateOfBirth ? new Date(p.dateOfBirth).toISOString().slice(0, 10) : null,
        gender: p.gender || null,
        team: p.team ? (teamName.get(idOf(p.team)) || 'another team') : null,
        sameTeam: isOnTeam(p, draft.team),
        // The child's team at THIS meet's level — final, when they have one.
        heldAt: level && teamAtLevel(p, level)
          ? { _id: teamAtLevel(p, level), name: teamName.get(teamAtLevel(p, level)) || 'another team' }
          : null,
        heldElsewhere: Boolean(level && teamAtLevel(p, level) && teamAtLevel(p, level) !== idOf(draft.team)),
        kind,
        enteredFor: enteredBy.get(String(p._id)) || null,
      }))
      .sort((a, b) => rank[a.kind] - rank[b.kind] || Number(b.sameTeam) - Number(a.sameTeam))
      .slice(0, 5);
  }

  /**
   * What a row does about its matches.
   *  - the admin chose -> that ('existing' must name one of the matches);
   *  - one exact match on this team or on no team -> use it, no question;
   *  - anything else that matched -> the admin must choose (a move between
   *    teams, two candidates, or a guess from a misread photo is never automatic).
   * @private
   * @returns {{state: 'none'|'new'|'linked'|'choose', match?: Object, auto?: boolean}}
   */
  _resolveMatch(row, matches) {
    const choice = row.matchChoice || (row.confirmDuplicate ? 'new' : null);
    if (choice === 'new') return { state: 'new' };
    if (choice === 'existing') {
      const match = matches.find((m) => sameId(m._id, row.matchPlayer));
      if (match) return { state: 'linked', match };
      return matches.length ? { state: 'choose' } : { state: 'none' };
    }
    if (matches.length === 0) return { state: 'none' };
    const exact = matches.filter((m) => m.kind === 'exact');
    // Automatic only for the child this team already has, or one on no team at
    // all — never one another team holds at this level.
    if (matches.length === 1 && exact.length === 1 && !exact[0].heldElsewhere && (exact[0].sameTeam || !exact[0].team)) {
      return { state: 'linked', match: exact[0], auto: true };
    }
    return { state: 'choose' };
  }

  // ── Step 6: submit ────────────────────────────────────────────────────────

  /**
   * Create and enter every player, one at a time, writing progress as it goes.
   * Safe to call again after any failure: rows that already have a player or
   * an entry are skipped.
   */
  async submit(actor, draftId) {
    const { draft, competition } = await this._draftFor(actor, draftId);
    if (draft.status === 'submitted') return this.view(actor, draftId);
    if (!draft.rows.length) throw new ValidationError('There are no players on this form');

    const checked = await this._check(draft, competition, { coach: this._isCoach(actor) });
    if (checked.needsConsent && !draft.guardianConsent) {
      throw new BusinessRuleError('Confirm that a parent or guardian agreed for every player under 18', { reason: 'GUARDIAN_CONSENT' });
    }
    if (checked.blocking > 0) {
      throw new BusinessRuleError('Fix the rows marked in red first', { reason: 'ROWS_INVALID', rows: checked.rows.filter((r) => r.issues.some((i) => i.level === 'error')).map((r) => String(r._id)) });
    }
    const registration = (competition.registeredTeams || []).find((rt) => sameId(rt.coach, draft.coach));
    if (registration?.isSubmitted) throw new ConflictError('This coach\'s team is already submitted for this competition.');

    const locked = await this.drafts.acquireSubmitLock(draftId);
    if (!locked) throw new ConflictError('This form is being submitted from another screen. Wait a moment and refresh.');

    const coachId = idOf(draft.coach);
    const linkFor = new Map(checked.rows.map((r) => [String(r._id), r.linkedPlayer]));
    const checkedRow = new Map(checked.rows.map((r) => [String(r._id), r]));
    try {
      for (const row of locked.rows) {
        let playerId = row.player;
        let loginId = row.loginId;

        if (!playerId) {
          const first = titleCase(row.firstName);
          const last = titleCase(row.lastName);
          const reuse = linkFor.get(String(row._id));
          if (reuse) {
            // The child already has a Player ID: keep it. They become this
            // team's at the meet's level — refused when another team holds
            // them there. A team is final per level; nobody moves them.
            const existing = await this.playerRepository.findById(reuse._id);
            if (!existing) throw new NotFoundError('Player');
            await this.playerTeamService?.ensureForEntry({
              player: existing,
              teamId: idOf(draft.team),
              level: competition.level,
              actor: this._teamActor(actor),
              via: 'walk-in-desk',
              claim: true,
            });
            playerId = existing._id;
            loginId = existing.loginId;
            // The slip shows the account's own spelling, not the paper's.
            await this.drafts.updateRow(draftId, row._id, {
              firstName: tidyName(String(existing.firstName).replace(/&#x27;/gi, "'")),
              lastName: tidyName(String(existing.lastName).replace(/&#x27;/gi, "'")),
            });
            await this._audit(actor, 'WALK_IN_PLAYER_LINKED', 'player', existing._id, {
              loginId, draft: String(draftId), level: competition.level, team: String(idOf(draft.team)),
            });
          } else {
            const { player } = await this.coachPlayerService.registerPlayer(coachId, {
              firstName: escapeName(first),
              lastName: escapeName(last),
              dateOfBirth: parseDate(row.dateOfBirth),
              gender: row.gender,
              guardianConsent: draft.guardianConsent,
              // The desk ran its own duplicate check, with the admin's answer.
              confirmDuplicate: true,
            }, { level: competition.level, actor: this._teamActor(actor), via: 'walk-in-desk' });
            playerId = player._id;
            loginId = player.loginId;
            // "A different child" over an exact match: a real namesake, on record.
            const namesake = (checkedRow.get(String(row._id))?.matches || []).find((m) => m.kind === 'exact');
            if (namesake) {
              await this._audit(actor, 'WALK_IN_DIFFERENT_CHILD', 'player', player._id, {
                loginId, draft: String(draftId), namesake: namesake.loginId, namesakeTeam: namesake.heldAt?.name || namesake.team || null,
              });
            }
          }
          await this.drafts.updateRow(draftId, row._id, { player: playerId, loginId });
        }

        if (!row.entered) {
          await this.coachService.addPlayerToAgeGroup(coachId, idOf(draft.competition), {
            playerId: String(playerId),
            ageGroup: row.ageGroup,
            gender: row.gender,
            apparatus: row.apparatus,
          }, { actor: this._teamActor(actor), via: 'walk-in-desk' });
          await this.drafts.updateRow(draftId, row._id, { entered: true });
        }
      }

      await this.drafts.updateById(draftId, { status: 'submitted', submittedAt: new Date() });
      await this._audit(actor, 'WALK_IN_SUBMITTED', 'competition', draft.competition, {
        draft: String(draftId), coach: coachId, players: locked.rows.length,
      });
    } finally {
      await this.drafts.releaseSubmitLock(draftId);
    }
    return this.view(actor, draftId);
  }

  // ── Step 7: payment (the coach's own checkout, taken by the admin) ───────

  /** @private */
  async _payable(actor, draftId) {
    if (this._isCoach(actor)) throw new BusinessRuleError('Pay from your dashboard (Pay Fees).');
    const { draft } = await this._draftFor(actor, draftId);
    if (draft.status !== 'submitted') throw new BusinessRuleError('Submit the form before taking payment.');
    return { draft, coachId: idOf(draft.coach), competitionId: idOf(draft.competition) };
  }

  async createPaymentOrder(actor, draftId) {
    const { coachId, competitionId } = await this._payable(actor, draftId);
    return this.coachService.createTeamPaymentOrder(coachId, competitionId, { recordedBy: actor.id });
  }

  async verifyPayment(actor, draftId, payload) {
    const { coachId, competitionId } = await this._payable(actor, draftId);
    const result = await this.coachService.verifyTeamPaymentAndSubmit(coachId, competitionId, payload, { recordedBy: actor.id });
    await this._markPaid(actor, draftId, 'razorpay');
    return { ...result, draft: await this.view(actor, draftId) };
  }

  /**
   * A reopened team with nobody new to pay for: lock it again at no charge
   * (CoachService.resubmitPaidTeam refuses if anyone still owes).
   */
  async resubmitPaid(actor, draftId) {
    const { coachId, competitionId } = await this._payable(actor, draftId);
    const result = await this.coachService.resubmitPaidTeam(coachId, competitionId);
    await this._markPaid(actor, draftId, 'already-paid');
    return { ...result, draft: await this.view(actor, draftId) };
  }

  async quoteDiscount(actor, draftId, discountCode) {
    const { coachId, competitionId } = await this._payable(actor, draftId);
    return this.coachService.quoteTeamPaymentWithDiscount(coachId, competitionId, discountCode);
  }

  async redeemDiscount(actor, draftId, discountCode) {
    const { coachId, competitionId } = await this._payable(actor, draftId);
    const result = await this.coachService.redeemDiscountAndSubmit(coachId, competitionId, discountCode, { recordedBy: actor.id });
    await this._markPaid(actor, draftId, 'discount');
    return { ...result, draft: await this.view(actor, draftId) };
  }

  /** @private */
  async _markPaid(actor, draftId, method) {
    await this.drafts.updateById(draftId, { status: 'paid', paidAt: new Date() });
    const draft = await this.drafts.findById(draftId);
    await this._audit(actor, 'WALK_IN_PAID', 'competition', draft.competition, { draft: String(draftId), method });
  }

  // ── Step 8: slip ──────────────────────────────────────────────────────────

  async slip(actor, draftId) {
    const view = await this.view(actor, draftId);
    return {
      competition: { name: view.competition.name, place: view.competition.place, startDate: view.competition.startDate },
      coach: view.coach,
      team: view.team,
      status: view.status,
      payment: view.registration ? {
        status: view.registration.paymentStatus,
        amount: view.registration.paymentAmount,
        paymentId: view.registration.paymentId,
      } : null,
      paidAt: view.paidAt,
      players: view.rows.filter((r) => r.player).map((r) => ({
        name: `${titleCase(r.firstName)} ${titleCase(r.lastName)}`,
        loginId: r.loginId,
        gender: r.gender,
        ageGroup: r.ageGroup,
        apparatus: r.apparatus,
        dateOfBirth: r.dateOfBirth,
      })),
    };
  }

  /** @private */
  async _audit(actor, action, resource, resourceId, details = {}) {
    try {
      await this.auditLogRepository?.logAction?.({
        adminId: actor.id,
        adminType: this._isCoach(actor) ? 'coach' : (isSuperAdmin(actor.user, actor.userType) ? 'superadmin' : 'admin'),
        action,
        resource,
        resourceId: String(resourceId),
        details,
      });
    } catch (error) {
      this.logger?.error?.('Could not write the walk-in audit log', { error: error.message, action });
    }
  }
}

module.exports = WalkInService;
module.exports.dateFromParts = dateFromParts;
module.exports.titleCase = titleCase;
module.exports.parseDate = parseDate;
module.exports.NAME_PATTERN = NAME_PATTERN;
