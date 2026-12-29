const { fullName, coachCard, enteredPlayerCard, stripSensitiveFields } = require('../../utils/data/user-projection.util');
const { NotFoundError, ValidationError } = require('../../errors');
const mongoose = require('mongoose');
const Player = require('../../models/Player');
const PlayerPaymentOrder = require('../../models/PlayerPaymentOrder');
const { encrypt, decrypt } = require('../../utils/security/data-encryption.util');
const { calculatePlayerAdditionAmount, resolveFeeWindow, ageGenderBreakdown } = require('../../config/payment.config');
const { applyApparatusByGender } = require('../../utils/data/competition-apparatus.util');
const { applyAgeGroups } = require('../../utils/data/custom-age-groups.util');
const { hasRoomInSquad, isValidTeamSize, TEAM_SIZES } = require('../../utils/scoring/team-championship.util');
const { assertAgeGroup } = require('../../utils/data/age-eligibility.util');

const { requireReason } = require('../superadmin/correction.service');
const ONLY_ONE_OWNER = 'There is only one Super Admin. Hand ownership over on the server with scripts/createSuperAdmin.js --transfer-to <email>.';
const TEAM_SIZE_MESSAGE = `Max team size must be ${TEAM_SIZES.join(' or ')} players per age group`;
const {
  RAZORPAY_CURRENCY,
  razorpayClient,
  buildReceipt,
  verifyPaymentSignature,
  fetchPaymentDetails,
  fetchOrder,
  assertOrderIsFor,
  assertPaymentNotUsed,
  isPaymentSuccessful,
  ensureCaptured,
  paidAtFrom,
} = require('../payment/razorpay.gateway');
const { recordPayment } = require('../payment/team-payment');

const { EMAIL_TYPES } = Player;

/**
 * Read one of the competition's fee-window dates off a create/update payload.
 *
 * `''` is what an emptied `<input type="date">` sends, and it has to mean
 * "unset" rather than "the epoch" — otherwise clearing the Opening Date in the
 * edit form would open registration in 1970 instead of removing the gate.
 *
 * @param {Object} payload
 * @param {string} field
 * @returns {{ present: boolean, value: Date | null }}
 * @throws {ValidationError} when the value is present but not a date
 */
function readWindowDate(payload, field) {
  if (!Object.prototype.hasOwnProperty.call(payload, field)) {
    return { present: false, value: null };
  }
  const raw = payload[field];
  if (raw === null || raw === undefined || raw === '') {
    return { present: true, value: null };
  }
  const date = raw instanceof Date ? raw : new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new ValidationError(`${field} must be a valid date`);
  }
  return { present: true, value: date };
}

/**
 * Validate and normalise the late-fee window on a competition payload.
 *
 * Runs on both create and update, and on update it has to reason about fields
 * the payload may not carry — so anything absent falls back to what is already
 * stored. Ordering is checked here rather than in a schema validator because
 * the repository updates through `findByIdAndUpdate`, where a validator cannot
 * see its sibling paths (see the comment on `src/models/Competition.js`).
 *
 * @param {Object} payload - incoming body (mutated copy is returned)
 * @param {Object} [existing] - the stored competition, on update
 * @returns {Object} the payload with the window fields coerced
 * @throws {ValidationError}
 */
function normalizeFeeWindow(payload, existing = null) {
  const body = { ...payload };

  const openDate = readWindowDate(payload, 'registrationOpenDate');
  const dueDate = readWindowDate(payload, 'feeDueDate');
  const endDate = readWindowDate(payload, 'endDate');
  const startDate = readWindowDate(payload, 'startDate');

  if (openDate.present) body.registrationOpenDate = openDate.value;
  if (dueDate.present) body.feeDueDate = dueDate.value;

  if (Object.prototype.hasOwnProperty.call(payload, 'lateFee')) {
    const raw = payload.lateFee;
    if (raw === null || raw === undefined || raw === '') {
      body.lateFee = 0;
    } else {
      const lateFee = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(lateFee) || lateFee < 0) {
        throw new ValidationError('Late fee must be a number of rupees, zero or more');
      }
      body.lateFee = lateFee;
    }
  }

  // Effective values: what the competition will look like once this write lands.
  const effective = (incoming, stored) => {
    if (incoming.present) return incoming.value;
    const fallback = stored === null || stored === undefined ? null : new Date(stored);
    return fallback && !Number.isNaN(fallback.getTime()) ? fallback : null;
  };

  const start = effective(startDate, existing?.startDate);
  const open = effective(openDate, existing?.registrationOpenDate);
  const due = effective(dueDate, existing?.feeDueDate);
  const end = effective(endDate, existing?.endDate);

  if (open && due && open > due) {
    throw new ValidationError('The last date to pay fees cannot be before the competition opening date');
  }

  /*
   * Both fee dates close BEFORE the meet opens.
   *
   * Money is settled in advance: a deadline falling on or inside the
   * competition would let a coach still be paying the base fee while their
   * athletes compete. Strict `>=`, so the start day itself is already too late.
   *
   * The end-date check below is implied by this one whenever `startDate` is
   * present — which it always should be, since the model requires it. It stays
   * because `updateById` goes through `findByIdAndUpdate`, where the schema's
   * own start/end ordering validator cannot read its sibling paths, so a stored
   * competition with the two reversed is not impossible.
   */
  if (open && start && open >= start) {
    throw new ValidationError('The competition opening date must be before the competition start date');
  }
  if (due && start && due >= start) {
    throw new ValidationError('The last date to pay fees must be before the competition start date');
  }
  if (due && end && due >= end) {
    throw new ValidationError('The last date to pay fees must be before the competition end date');
  }

  const effectiveLateFee = Object.prototype.hasOwnProperty.call(body, 'lateFee')
    ? body.lateFee
    : Number(existing?.lateFee) || 0;

  // A late fee with no deadline to be late for can never be charged, and a
  // super admin who typed one plainly meant it to be.
  if (effectiveLateFee > 0 && !due) {
    throw new ValidationError('Set a last date to pay fees before setting a late fee amount');
  }

  // No "age cut-off year" any more: ages are measured on 31 December of the
  // year the meet is held (cop-rules#ageCutoffYear). An old client sending
  // one is ignored, never stored.
  delete body.ageCutoffYear;

  return body;
}

class SuperAdminService {
  constructor({
    authenticationService,
    adminRepository,
    coachRepository,
    teamRepository,
    judgeRepository,
    competitionRepository,
    competitionService,
    transactionRepository,
    playerRepository,
    logger,
    config,
    correctionService,
  }) {
    this.corrections = correctionService;
    this.authenticationService = authenticationService;
    this.adminRepository = adminRepository;
    this.coachRepository = coachRepository;
    this.teamRepository = teamRepository;
    this.judgeRepository = judgeRepository;
    this.competitionRepository = competitionRepository;
    this.competitionService = competitionService;
    this.transactionRepository = transactionRepository;
    this.playerRepository = playerRepository;
    this.logger = logger;
    this.config = config;
  }

  /**
   * Find a competition registration row by team document id or by registration subdocument _id.
   */
  _findRegisteredTeam(competition, teamId) {
    if (!competition?.registeredTeams?.length || !teamId) return undefined;
    return competition.registeredTeams.find(
      (rt) => rt.team?.toString() === teamId || rt._id?.toString() === teamId
    );
  }

  /** Team document id to store on Player / transactions (registration may be keyed by subdoc _id). */
  _canonicalTeamId(registeredTeam, requestedTeamId) {
    if (registeredTeam?.team) return registeredTeam.team.toString();
    return requestedTeamId;
  }

  async loginSuperAdmin(email, password) {
    const result = await this.authenticationService.login(email, password, 'admin');
    const role = result?.user?.role;
    if (role !== 'superadmin') {
      throw new NotFoundError('Super admin account');
    }
    return result;
  }

  async getAllAdmins() {
    const admins = await this.adminRepository.find({}, { sort: { createdAt: -1 } });
    return admins.map(stripSensitiveFields);
  }
  /** A new admin is always an admin: there is one Super Admin, the owner (Phase 1). */
  async createAdmin(payload = {}) {
    if (payload.role !== undefined && payload.role !== 'admin') throw new ValidationError(ONLY_ONE_OWNER);
    return this.authenticationService.register({ ...payload, role: 'admin' }, 'admin');
  }
  /**
   * Edit an admin. An allow-list, not the request body (security audit
   * 2026-10-31, L3): the body used to be written as-is, so any field on the
   * Admin document — lockout counters, reset codes, anything — could be set.
   * These are the fields the Management screen edits, plus a password, which
   * updateById saves through the model's pre-save hook and so is hashed.
   */
  async updateAdmin(adminId, payload = {}, actorId = null) {
    const updates = {};
    if (payload.name !== undefined) updates.name = String(payload.name).trim();
    if (payload.email !== undefined) updates.email = String(payload.email).trim().toLowerCase();
    const target = await this.adminRepository.findById(adminId);
    if (!target) throw new NotFoundError('Admin');
    const isOwner = target.role === 'superadmin';
    if (payload.role !== undefined && payload.role !== target.role) {
      // Nobody is promoted to, or demoted from, Super Admin over HTTP.
      throw new ValidationError(ONLY_ONE_OWNER);
    }
    if (payload.isActive !== undefined) {
      updates.isActive = payload.isActive === true || payload.isActive === 'true';
      if (isOwner && !updates.isActive) throw new ValidationError('The Super Admin account cannot be deactivated');
    }
    if (payload.password !== undefined && payload.password !== '') {
      if (String(payload.password).length < 8) {
        throw new ValidationError('Password must be at least 8 characters long');
      }
      updates.password = String(payload.password);
    }
    const updated = await this.adminRepository.updateById(adminId, updates);
    await this._record(actorId, {
      entity: 'admin', entityId: adminId, action: 'ADMIN_UPDATED', label: target.name, reason: payload.reason,
      before: target, after: { ...updated, password: updates.password ? '(changed)' : undefined },
      fields: Object.keys(updates), undoable: !updates.password,
    });
    return updated ? stripSensitiveFields(updated) : updated;
  }

  /** Write a correction when the record service is wired (absent in some harnesses). */
  async _record(actorId, entry) {
    if (!this.corrections || !actorId) return null;
    return this.corrections.record({ actor: { id: actorId }, ...entry });
  }
  async deleteAdmin(adminId, actorId = null) {
    const target = await this.adminRepository.findById(adminId);
    if (!target) throw new NotFoundError('Admin');
    if (target.role === 'superadmin') throw new ValidationError('The Super Admin account cannot be deleted');
    const result = await this.adminRepository.deleteById(adminId);
    await this._record(actorId, {
      entity: 'admin', entityId: adminId, action: 'ADMIN_DELETED', label: target.name,
      extra: { snapshot: { name: target.name, email: target.email, competitions: (target.competitions || []).map(String) } },
    });
    return result;
  }

  /**
   * Every coach, for the superadmin's management table.
   *
   * The table renders one name per row, so the two stored halves are composed
   * here — `.lean()` results carry no virtuals, which is why this is a map and
   * not a schema virtual.
   */
  async getAllCoaches() {
    const coaches = await this.coachRepository.find({}, { sort: { createdAt: -1 } });
    return coaches.map((coach) => ({ ...stripSensitiveFields(coach), name: fullName(coach) }));
  }
  /**
   * Activate only. A coach cannot be deactivated: the requests of the players
   * they registered are theirs alone to decide, so a deactivated coach would
   * strand them. `isActive: false` is refused; true brings back a coach
   * deactivated before this rule.
   */
  async updateCoachStatus(coachId, isActive, actorId = null) {
    if (isActive !== true && isActive !== 'true') {
      throw new ValidationError('Coaches cannot be deactivated');
    }
    const updated = await this.coachRepository.updateById(coachId, { isActive: true });
    await this._record(actorId, { entity: 'coach', entityId: coachId, action: 'COACH_ACTIVATED', label: fullName(updated || {}) });
    return updated;
  }

  async getAllTeams(filters = {}) {
    const { gender, ageGroup, competition } = filters;
    
    // If competition filter is provided, get teams from Competition.registeredTeams
    if (competition) {
      const comp = await this.competitionRepository.findById(competition);
      if (!comp || !comp.registeredTeams) {
        return [];
      }
      
      // Filter registered teams by gender and ageGroup
      let filteredRegisteredTeams = comp.registeredTeams.filter(rt => rt.isActive);
      
      if (gender || ageGroup) {
        filteredRegisteredTeams = filteredRegisteredTeams.filter(rt => {
          // Check if any player in the team matches the gender/ageGroup filter
          return rt.players.some(p => {
            const matchesGender = !gender || p.gender === gender;
            const matchesAgeGroup = !ageGroup || p.ageGroup === ageGroup;
            return matchesGender && matchesAgeGroup;
          });
        });
      }
      
      // Get team IDs
      const teamIds = filteredRegisteredTeams.map(rt => rt.team);
      
      if (teamIds.length === 0) {
        return [];
      }
      
      // Fetch actual team documents with coach populated
      const teams = await this.teamRepository.find(
        { _id: { $in: teamIds } },
        { populate: 'coach' }
      );
      
      // Build response with players from registeredTeams
      const teamsWithPlayers = await Promise.all(
        teams.map(async (team) => {
          const registeredTeam = filteredRegisteredTeams.find(
            rt => rt.team.toString() === team._id.toString()
          );
          
          // Get player details with age groups from registered team
          const playerIds = registeredTeam.players.map(p => p.player);
          const players = await this.playerRepository.find({ _id: { $in: playerIds } });
          
          // Map players with age groups from registered team data
          let playersWithAgeGroups = players.map(player => {
            const registeredPlayer = registeredTeam.players.find(
              rp => rp.player.toString() === player._id.toString()
            );
            return {
              ...enteredPlayerCard(player, registeredPlayer),
              // The superadmin list shows apparatus; the admin list does not.
              apparatus: registeredPlayer?.apparatus
            };
          });
          
          // Apply gender and ageGroup filters to the players list
          if (gender || ageGroup) {
            playersWithAgeGroups = playersWithAgeGroups.filter(player => {
              const matchesGender = !gender || player.gender === gender;
              const matchesAgeGroup = !ageGroup || player.ageGroup === ageGroup;
              return matchesGender && matchesAgeGroup;
            });
          }
          
          return {
            _id: team._id,
            name: team.name,
            coach: coachCard(team.coach),
            playerCount: playersWithAgeGroups.length,
            players: playersWithAgeGroups,
            description: team.description,
            isActive: team.isActive,
            isSubmitted: registeredTeam.isSubmitted,
            paymentStatus: registeredTeam.paymentStatus,
            createdAt: team.createdAt,
            updatedAt: team.updatedAt
          };
        })
      );
      
      return teamsWithPlayers;
    }
    
    // If no competition filter, get all teams (original behavior)
    const teams = await this.teamRepository.find({}, { 
      sort: { createdAt: -1 },
      populate: 'coach'
    });
    
    // Fetch every team's players in ONE query and group them in memory, rather
    // than a find() per team. Promise.all made the round-trips concurrent but
    // there were still 1 + N of them, and this list is unpaginated — the query
    // count grew with the size of the event.
    const playersByTeam = await this.groupPlayersByTeam(teams.map((t) => t._id));

    const teamsWithPlayers = await Promise.all(
      teams.map(async (team) => {
        const players = playersByTeam.get(String(team._id)) || [];
        return {
          _id: team._id,
          name: team.name,
          coach: coachCard(team.coach),
          playerCount: players.length,
          players: players.map(p => ({
            _id: p._id,
            firstName: p.firstName,
            lastName: p.lastName,
            email: p.email,
            ageGroup: p.ageGroup,
            gender: p.gender
          })),
          description: team.description,
          isActive: team.isActive,
          createdAt: team.createdAt,
          updatedAt: team.updatedAt
        };
      })
    );
    
    return teamsWithPlayers;
  }
  /**
   * Load the players for many teams in a single query, grouped by team id.
   *
   * Replaces the `find({ team })`-per-team pattern this file used in several
   * places. Keys are stringified because `team` comes back as an ObjectId and
   * `Map` lookups are by identity.
   *
   * @param {Array<import('mongoose').Types.ObjectId|string>} teamIds
   * @returns {Promise<Map<string, Object[]>>} team id → its players
   */
  async groupPlayersByTeam(teamIds) {
    const grouped = new Map();
    if (!teamIds || teamIds.length === 0) {
      return grouped;
    }

    // On a team's roster: their old single team, or theirs at any level.
    const players = await this.playerRepository.find({
      $or: [{ team: { $in: teamIds } }, { 'levelTeams.team': { $in: teamIds } }],
    });
    const wanted = new Set(teamIds.map(String));

    for (const player of players) {
      const keys = new Set([player.team, ...(player.levelTeams || []).map((e) => e.team)]
        .filter(Boolean).map(String).filter((key) => wanted.has(key)));
      for (const key of keys) {
        const bucket = grouped.get(key);
        if (bucket) {
          bucket.push(player);
        } else {
          grouped.set(key, [player]);
        }
      }
    }

    return grouped;
  }

  async deleteTeam(teamId) { return this.teamRepository.updateById(teamId, { isActive: false }); }
  async deleteJudge(judgeId) { return this.judgeRepository.deleteById(judgeId); }

  /**
   * Check a new competition's details and derive what is stored from them.
   * Shared with the public request form, so a request that is accepted can be created.
   */
  buildCompetitionBody(payload) {
    const rawFee = payload.playerFee;
    const playerFee = typeof rawFee === 'number' ? rawFee : Number(rawFee);
    if (!Number.isFinite(playerFee) || playerFee < 0) {
      throw new ValidationError('A valid per-player fee (INR) is required for each competition');
    }
    // The per-gender apparatus is validated here and `apparatusConfig` is
    // derived from it, so the two cannot disagree.
    const body = applyAgeGroups(applyApparatusByGender({ ...normalizeFeeWindow(payload), playerFee }));

    // Mandatory: it caps every team per age group and decides the Team
    // Championship count (4 → best 3, 6 → best 5).
    if (!isValidTeamSize(payload.maxTeamSize)) {
      throw new ValidationError(TEAM_SIZE_MESSAGE);
    }
    body.maxTeamSize = Number(payload.maxTeamSize);
    return body;
  }

  async createCompetition(payload, adminId) {
    const body = this.buildCompetitionBody(payload);

    // Use admins from payload if provided, otherwise default to the creator
    const assignedAdmins = body.admins && body.admins.length > 0 
      ? body.admins 
      : [adminId];
    
    // Create competition with assigned admins
    const competition = await this.competitionRepository.create({ 
      ...body, 
      createdBy: adminId, 
      admins: assignedAdmins 
    });
    
    // Update competitions array for all assigned admins (bidirectional relationship)
    for (const assignedAdminId of assignedAdmins) {
      const admin = await this.adminRepository.findById(assignedAdminId);
      if (admin) {
        const adminCompetitions = Array.from(new Set([...(admin.competitions || []).map(String), String(competition._id)]));
        await this.adminRepository.updateById(assignedAdminId, { competitions: adminCompetitions });
      }
    }
    
    return competition;
  }
  async getAllCompetitions() { 
    return this.competitionRepository.find({ isDeleted: false }, { 
      sort: { createdAt: -1 },
      populate: { path: 'admins', select: 'name email role isActive' }
    }); 
  }
  
  async getCompetitionById(id) { 
    return this.competitionRepository.findById(id, {
      populate: { path: 'admins', select: 'name email role isActive' }
    }); 
  }
  
  async updateCompetition(id, payload, actorId = null) {
    const seen = {};
    const updated = await this._updateCompetition(id, payload, seen);
    const before = seen.before;
    await this._record(actorId, {
      entity: 'competition', entityId: id, action: 'COMPETITION_UPDATED', label: updated?.name || before?.name,
      reason: payload?.reason, competitionId: id, before, after: updated,
      fields: ['name', 'level', 'place', 'year', 'startDate', 'endDate', 'registrationOpenDate', 'feeDueDate', 'playerFee', 'lateFee', 'apparatusFees', 'maxTeamSize', 'competitionTypes', 'apparatusByGender', 'ageGroups', 'customAgeGroups', 'description', 'status'],
    });
    return updated;
  }

  async _updateCompetition(id, payload, seen = {}) {
    /*
     * The stored competition is needed to validate the window: an edit that
     * only moves the End Date still has to be checked against the fee deadline
     * already on file, and vice versa.
     */
    const existing = await this.competitionRepository.findById(id);
    if (!existing) throw new NotFoundError('Competition');
    seen.before = existing;

    const body = applyAgeGroups(applyApparatusByGender(normalizeFeeWindow(payload, existing), existing.competitionTypes), existing);

    if (Object.prototype.hasOwnProperty.call(payload, 'maxTeamSize')) {
      if (!isValidTeamSize(payload.maxTeamSize)) {
        throw new ValidationError(TEAM_SIZE_MESSAGE);
      }
      body.maxTeamSize = Number(payload.maxTeamSize);
    }

    if (Object.prototype.hasOwnProperty.call(payload, 'playerFee')) {
      const rawFee = payload.playerFee;
      const playerFee = typeof rawFee === 'number' ? rawFee : Number(rawFee);
      if (!Number.isFinite(playerFee) || playerFee < 0) {
        throw new ValidationError('A valid per-player fee (INR) is required for each competition');
      }
      return this.competitionRepository.updateById(id, { ...body, playerFee });
    }
    return this.competitionRepository.updateById(id, body);
  }
  async deleteCompetition(id, actorId = null) {
    const before = await this.competitionRepository.findById(id);
    const result = await this.competitionService.deleteCompetition(id);
    await this._record(actorId, { entity: 'competition', entityId: id, action: 'COMPETITION_DELETED', label: before?.name, competitionId: id });
    return result;
  }

  /** Bring back a deleted (soft-deleted) competition. */
  async restoreCompetition(id, actorId, reason) {
    const why = requireReason(reason);
    const Competition = this.competitionRepository.model;
    const doc = await Competition.findOne({ _id: id, isDeleted: true }).lean();
    if (!doc) throw new NotFoundError('Deleted competition');
    await Competition.updateOne({ _id: id }, { $set: { isDeleted: false } });
    await this._record(actorId, { entity: 'competition', entityId: id, action: 'COMPETITION_RESTORED', label: doc.name, reason: why, competitionId: id });
    return this.competitionRepository.findById(id);
  }

  /** Deleted competitions, for the restore list. */
  async getDeletedCompetitions() {
    return this.competitionRepository.model.find({ isDeleted: true }).select('name year place level startDate endDate updatedAt').sort({ updatedAt: -1 }).lean();
  }

  async assignAdminToCompetition(id, adminId) {
    const competition = await this.competitionRepository.findById(id);
    if (!competition) throw new NotFoundError('Competition');
    
    // Check if admin exists
    const admin = await this.adminRepository.findById(adminId);
    if (!admin) throw new NotFoundError('Admin');
    
    // Update competition's admins array
    const admins = Array.from(new Set([...(competition.admins || []).map(String), String(adminId)]));
    await this.competitionRepository.updateById(id, { admins });
    
    // Update admin's competitions array (bidirectional relationship)
    const adminCompetitions = Array.from(new Set([...(admin.competitions || []).map(String), String(id)]));
    await this.adminRepository.updateById(adminId, { competitions: adminCompetitions });
    
    // Return populated competition
    return this.competitionRepository.findById(id, {
      populate: { path: 'admins', select: 'name email role isActive' }
    });
  }

  async removeAdminFromCompetition(id, adminId) {
    const competition = await this.competitionRepository.findById(id);
    if (!competition) throw new NotFoundError('Competition');
    
    // Update competition's admins array
    const admins = (competition.admins || []).map(String).filter((v) => v !== String(adminId));
    await this.competitionRepository.updateById(id, { admins });
    
    // Update admin's competitions array (bidirectional relationship)
    const admin = await this.adminRepository.findById(adminId);
    if (admin) {
      const adminCompetitions = (admin.competitions || []).map(String).filter((v) => v !== String(id));
      await this.adminRepository.updateById(adminId, { competitions: adminCompetitions });
    }
    
    // Return populated competition
    return this.competitionRepository.findById(id, {
      populate: { path: 'admins', select: 'name email role isActive' }
    });
  }

  async getSystemStats() {
    const [admins, coaches, teams, competitions] = await Promise.all([
      this.adminRepository.count({}),
      this.coachRepository.count({}),
      this.teamRepository.count({}),
      this.competitionRepository.count({}),
    ]);
    return { admins, coaches, teams, competitions };
  }

  async getSuperAdminDashboard(competitionId) {
    const systemStats = await this.getSystemStats();
    
    // Calculate competition statistics
    let competitionStats = {};
    
    if (competitionId) {
      // Get stats for specific competition
      const competition = await this.competitionRepository.findById(competitionId);
      if (!competition) {
        throw new NotFoundError('Competition');
      }
      
      const registeredTeams = competition.registeredTeams || [];
      const activeTeams = registeredTeams.filter(rt => rt.isActive);
      
      // Get all player IDs from registered teams
      const allPlayerIds = [];
      activeTeams.forEach(rt => {
        rt.players.forEach(p => {
          if (p.player) {
            allPlayerIds.push(p.player);
          }
        });
      });
      
      // Fetch all players
      const players = await this.playerRepository.find({ _id: { $in: allPlayerIds } });
      
      // Create a map of player IDs to player data for quick lookup
      const playerMap = new Map();
      players.forEach(p => {
        playerMap.set(p._id.toString(), p);
      });
      
      // Count statistics
      let boysTeams = 0;
      let girlsTeams = 0;
      let totalBoys = 0;
      let totalGirls = 0;
      
      activeTeams.forEach(rt => {
        const teamPlayers = rt.players.map(p => {
          const player = playerMap.get(p.player.toString());
          return {
            gender: p.gender || player?.gender,
            ageGroup: p.ageGroup || player?.ageGroup
          };
        });
        
        const hasBoys = teamPlayers.some(p => p.gender === 'Male');
        const hasGirls = teamPlayers.some(p => p.gender === 'Female');
        
        if (hasBoys) boysTeams++;
        if (hasGirls) girlsTeams++;
        
        teamPlayers.forEach(p => {
          if (p.gender === 'Male') totalBoys++;
          if (p.gender === 'Female') totalGirls++;
        });
      });
      
      competitionStats = {
        totalTeams: activeTeams.length,
        totalParticipants: totalBoys + totalGirls,
        boysTeams,
        girlsTeams,
        totalBoys,
        totalGirls,
        ageGenderBreakdown: ageGenderBreakdown(activeTeams)
      };
    } else {
      // Get stats for all competitions
      const allCompetitions = await this.competitionRepository.find({ isDeleted: false });
      
      // Use Sets to track unique teams and players across all competitions
      const uniqueTeamIds = new Set();
      const uniquePlayerIds = new Set();
      let boysTeams = 0;
      let girlsTeams = 0;
      let totalBoys = 0;
      let totalGirls = 0;
      let activeCompetitions = 0;
      
      // Track which teams have boys/girls to avoid double counting
      const teamGenderMap = new Map(); // teamId -> { hasBoys: boolean, hasGirls: boolean }
      
      for (const competition of allCompetitions) {
        if (competition.isActive) activeCompetitions++;
        
        const registeredTeams = competition.registeredTeams || [];
        const activeTeams = registeredTeams.filter(rt => rt.isActive);
        
        // Get all player IDs from registered teams
        const allPlayerIds = [];
        activeTeams.forEach(rt => {
          rt.players.forEach(p => {
            if (p.player) {
              allPlayerIds.push(p.player);
            }
          });
        });
        
        // Fetch all players for this competition
        const players = await this.playerRepository.find({ _id: { $in: allPlayerIds } });
        
        // Create a map of player IDs to player data
        const playerMap = new Map();
        players.forEach(p => {
          playerMap.set(p._id.toString(), p);
        });
        
        activeTeams.forEach(rt => {
          const teamId = rt.team.toString();
          uniqueTeamIds.add(teamId);
          
          const teamPlayers = rt.players.map(p => {
            const playerId = p.player.toString();
            uniquePlayerIds.add(playerId);
            
            const player = playerMap.get(playerId);
            return {
              id: playerId,
              gender: p.gender || player?.gender,
              ageGroup: p.ageGroup || player?.ageGroup
            };
          });
          
          const hasBoys = teamPlayers.some(p => p.gender === 'Male');
          const hasGirls = teamPlayers.some(p => p.gender === 'Female');
          
          // Track team gender composition (update if team appears in multiple competitions)
          if (!teamGenderMap.has(teamId)) {
            teamGenderMap.set(teamId, { hasBoys: false, hasGirls: false });
          }
          const teamGender = teamGenderMap.get(teamId);
          if (hasBoys) teamGender.hasBoys = true;
          if (hasGirls) teamGender.hasGirls = true;
        });
      }
      
      // Count boys/girls teams based on unique teams
      teamGenderMap.forEach(({ hasBoys, hasGirls }) => {
        if (hasBoys) boysTeams++;
        if (hasGirls) girlsTeams++;
      });
      
      // Count total boys and girls from unique players
      const allUniquePlayers = await this.playerRepository.find({ 
        _id: { $in: Array.from(uniquePlayerIds) } 
      });
      
      allUniquePlayers.forEach(player => {
        if (player.gender === 'Male') totalBoys++;
        if (player.gender === 'Female') totalGirls++;
      });
      
      competitionStats = {
        totalTeams: uniqueTeamIds.size,
        totalParticipants: allUniquePlayers.length,
        boysTeams,
        girlsTeams,
        totalBoys,
        totalGirls,
        totalCompetitions: allCompetitions.length,
        activeCompetitions
      };
    }
    
    return {
      competitionId: competitionId || null,
      stats: systemStats,
      competitionStats
    };
  }

  async getTransactions(competitionId) {
    const criteria = competitionId ? { competition: competitionId } : {};
    return this.transactionRepository.find(criteria, {
      sort: { createdAt: -1 },
      limit: 200,
      populate: [
        {
          path: 'competition',
          populate: {
            path: 'registeredTeams.players.player',
            select: 'firstName lastName name gender'
          }
        },
        'team',
        'coach'
      ]
    });
  }

  /**
   * Create payment order for adding a player
   * @param {string} superAdminId - Super admin ID
   * @param {Object} playerData - the whole form, as `addPlayer` takes it
   * @returns {Promise<Object>} Payment order details
   */
  async createPlayerPaymentOrder(superAdminId, playerData) {
    try {
      const { competitionId, firstName, lastName } = playerData;

      // Everything `addPlayer` would refuse is refused here, BEFORE any money
      // moves: afterwards there is a charge with no athlete to show for it.
      const { competition, team, playerDoc } = await this._prepareNewPlayer(playerData, superAdminId);
      await new Player(playerDoc).validate();

      /*
       * Calculate payment amount using centralized config with
       * competition-specific player fee, plus any late fee in force.
       *
       * The window is NOT asserted here. A coach is blocked outside it; a super
       * admin adding a player is the override for exactly the cases the window
       * would otherwise refuse, and an override the calendar can veto is not
       * one. They still pay the penalty — only the block is lifted.
       */
      const quotedAt = new Date();
      const feeWindow = resolveFeeWindow(competition, quotedAt);
      const amount = calculatePlayerAdditionAmount(playerData, competition, quotedAt);

      // Credentials, client and receipt scheme are shared with the coach's squad
      // payment path — see services/payment/razorpay.gateway.
      const razorpayKeyId = this.config?.get('razorpay.keyId') || '';
      const razorpay = razorpayClient(this.config);

      this.logger?.info?.('Creating Razorpay order for player addition', {
        amount,
        teamId: team._id.toString(),
        competitionId
      });

      const razorpayOrder = await razorpay.orders.create({
        amount: amount * 100, // Razorpay expects amount in paise
        currency: RAZORPAY_CURRENCY,
        receipt: buildReceipt(team._id),
        notes: {
          superAdminId: superAdminId.toString(),
          competitionId: competitionId.toString(),
          teamId: team._id.toString(),
          teamName: team.name,
          playerName: `${firstName} ${lastName}`,
          type: 'player_addition',
          feePhase: feeWindow.phase,
          lateFeePerPlayer: feeWindow.lateFeePerPlayer
        }
      });

      // Before the Super Admin can pay: this is how the webhook adds the player
      // if the browser never comes back.
      await PlayerPaymentOrder.create({
        orderId: razorpayOrder.id,
        superAdmin: superAdminId,
        competition: competitionId,
        team: team._id,
        details: encrypt(JSON.stringify(playerData), this.config),
      });

      this.logger?.info?.('Razorpay order created successfully for player addition', {
        superAdminId,
        competitionId,
        orderId: razorpayOrder.id,
        amount
      });

      return {
        order: {
          id: razorpayOrder.id,
          amount,
          currency: 'INR'
        },
        razorpayKeyId,
        team: {
          _id: team._id,
          name: team.name
        },
        playerData: {
          firstName,
          lastName
        },
        fee: {
          phase: feeWindow.phase,
          isLate: feeWindow.isLate,
          lateFeePerPlayer: feeWindow.lateFeePerPlayer,
          dueBy: feeWindow.dueBy,
          closesAt: feeWindow.closesAt
        }
      };
    } catch (error) {
      this.logger?.error?.('Error creating payment order for player addition', {
        error: error.message,
        stack: error.stack,
        razorpayError: error.error,
        statusCode: error.statusCode
      });
      
      // Handle Razorpay-specific errors
      if (error.error && error.error.description) {
        throw new ValidationError(error.error.description);
      }
      
      throw error;
    }
  }

  /**
   * Verify payment and add player to team
   * @param {string} superAdminId - Super admin ID
   * @param {Object} playerData - Player data
   * @param {Object} paymentPayload - Razorpay payment details
   * @returns {Promise<Object>} Created player details
   */
  async verifyPaymentAndAddPlayer(superAdminId, playerData, paymentPayload) {
    try {
      // Validate payment payload
      if (!paymentPayload?.razorpay_order_id || !paymentPayload?.razorpay_payment_id || !paymentPayload?.razorpay_signature) {
        throw new ValidationError('Missing required payment details');
      }

      // CRITICAL: Verify Razorpay payment signature server-side. The HMAC and
      // the constant-time comparison live in services/payment/razorpay.gateway,
      // shared with the coach's squad payment path.
      const signatureValid = verifyPaymentSignature(this.config, {
        orderId: paymentPayload.razorpay_order_id,
        paymentId: paymentPayload.razorpay_payment_id,
        signature: paymentPayload.razorpay_signature,
      });

      if (!signatureValid) {
        this.logger?.error?.('Payment signature verification failed', {
          superAdminId,
          orderId: paymentPayload.razorpay_order_id,
          paymentId: paymentPayload.razorpay_payment_id
        });
        throw new ValidationError('Payment verification failed: Invalid signature');
      }

      // Verify payment status with Razorpay API — the client's claim that it
      // succeeded is not evidence.
      let paymentDetails;
      try {
        paymentDetails = await fetchPaymentDetails(this.config, paymentPayload.razorpay_payment_id);
      } catch (error) {
        this.logger?.error?.('Failed to fetch payment details from Razorpay', {
          error: error.message,
          paymentId: paymentPayload.razorpay_payment_id
        });
        throw error;
      }

      // Check payment status
      if (!isPaymentSuccessful(paymentDetails)) {
        this.logger?.error?.('Payment not successful', {
          paymentId: paymentPayload.razorpay_payment_id,
          status: paymentDetails.status,
          orderId: paymentPayload.razorpay_order_id
        });
        
        throw new ValidationError(`Payment ${paymentDetails.status}. Please try again or contact support.`);
      }

      // Verify order ID matches
      if (paymentDetails.order_id !== paymentPayload.razorpay_order_id) {
        this.logger?.error?.('Order ID mismatch', {
          expected: paymentPayload.razorpay_order_id,
          received: paymentDetails.order_id
        });
        throw new ValidationError('Payment verification failed: Order mismatch');
      }

      // The order must be for THIS meet, and the payment unused (security
      // audit 2026-10-31, M5).
      assertOrderIsFor(await fetchOrder(this.config, paymentPayload.razorpay_order_id), {
        competitionId: playerData.competitionId,
      });

      // The webhook may add the player first, or while this is running. The
      // payment id is unique, so then this fails and the player is already there.
      let player;
      try {
        await assertPaymentNotUsed(
          { competitionRepository: this.competitionRepository, transactionRepository: this.transactionRepository },
          paymentPayload.razorpay_payment_id
        );
        paymentDetails = await ensureCaptured(this.config, paymentDetails);
        const order = await PlayerPaymentOrder.findOne({ orderId: paymentPayload.razorpay_order_id }).lean();
        player = await this._addPaidPlayer(
          (order && this._orderDetails(order)) || playerData,
          superAdminId,
          paymentDetails,
          { razorpay_signature: paymentPayload.razorpay_signature }
        );
      } catch (error) {
        const recorded = await this._recordedPayment(paymentPayload.razorpay_payment_id);
        const added = recorded?.player && await this.playerRepository.findById(recorded.player);
        if (!added) throw error;
        player = {
          id: added._id, firstName: added.firstName, lastName: added.lastName, email: added.email,
          loginId: added.loginId, team: added.team, ageGroup: added.ageGroup, gender: added.gender,
        };
      }

      this.logger?.info?.('Player added successfully with verified payment', { 
        superAdminId, 
        playerId: player.id,
        paymentId: paymentPayload.razorpay_payment_id,
        status: paymentDetails.status
      });

      return {
        ...player,
        verified: true,
        payment: paymentPayload
      };
    } catch (error) {
      this.logger?.error?.('Error verifying payment and adding player', {
        error: error.message,
        stack: error.stack,
        superAdminId
      });
      throw error;
    }
  }

  /** The completed Transaction this payment already has, if any. @private */
  _recordedPayment(paymentId) {
    return this.transactionRepository.findOne({ 'metadata.razorpay_payment_id': paymentId, paymentStatus: 'completed' });
  }

  /** The saved form, or null when it cannot be read (the key was changed). @private */
  _orderDetails(order) {
    return JSON.parse(decrypt(order.details, this.config));
  }

  /**
   * Check the amount and add the player this payment is for.
   *
   * Priced against the instant the payment was actually made — Razorpay's own
   * `created_at`, not ours — so a late-window payment is checked against the
   * late-window quote. Same reasoning, and the same narrow deadline-crossing
   * edge, as `team-payment.completeTeamEntry`.
   * @private
   */
  async _addPaidPlayer(playerData, superAdminId, payment, metadata = {}) {
    const competition = await this.competitionRepository.findById(playerData.competitionId);
    if (!competition) {
      throw new NotFoundError('Competition not found');
    }
    const paidAt = paidAtFrom(payment);
    const feeWindow = resolveFeeWindow(competition, paidAt);
    const expected = calculatePlayerAdditionAmount(playerData, competition, paidAt) * 100; // paise
    if (payment.amount !== expected) {
      this.logger?.error?.('Payment amount mismatch', {
        expected,
        received: payment.amount,
        paymentId: payment.id,
        competitionPlayerFee: competition.playerFee,
        feePhase: feeWindow.phase,
        lateFeePerPlayer: feeWindow.lateFeePerPlayer
      });
      throw new ValidationError('Payment verification failed: Amount mismatch');
    }

    const player = await this.addPlayer(playerData, superAdminId, {
      amount: payment.amount / 100, // Convert paise to rupees
      metadata: {
        razorpay_order_id: payment.order_id,
        razorpay_payment_id: payment.id,
        razorpay_status: payment.status,
        payment_method: payment.method,
        feePhase: feeWindow.phase,
        lateFeePerPlayer: feeWindow.lateFeePerPlayer,
        verifiedAt: new Date(),
        verified: true,
        ...metadata
      }
    });
    await PlayerPaymentOrder.deleteOne({ orderId: payment.order_id });
    return player;
  }

  /**
   * The webhook's half: add the player a captured payment is for, unless the
   * browser already did. Money that cannot be used is recorded for review.
   *
   * @param {Object} payment - Razorpay payment entity
   * @returns {Promise<boolean>} false when this is not a player order of ours
   */
  async completePlayerPayment(payment) {
    const order = await PlayerPaymentOrder.findOne({ orderId: payment.order_id }).lean();
    if (!order) return false;
    if (await this._recordedPayment(payment.id)) return true;

    try {
      const details = this._orderDetails(order);
      if (!details) throw new ValidationError("the player's details can no longer be read");
      await this._addPaidPlayer(details, order.superAdmin, payment);
    } catch (error) {
      if (await this._recordedPayment(payment.id)) return true; // the browser was first
      // A rule refused it. Anything else (the database) is thrown, so Razorpay retries.
      if (!error.isOperational && error.name !== 'ValidationError') throw error;
      this.logger?.error?.('Player payment needs review', { orderId: order.orderId, paymentId: payment.id, error: error.message });
      await recordPayment(this.transactionRepository, {
        source: 'superadmin',
        type: 'other',
        competition: order.competition,
        team: order.team,
        amount: payment.amount / 100,
        paymentStatus: 'completed',
        description: `Needs review: money received but the player was not added — ${error.message}`,
        metadata: {
          razorpay_order_id: payment.order_id,
          razorpay_payment_id: payment.id,
          reconciledAt: new Date(),
          needsReview: true,
        },
      });
    }
    return true;
  }

  /**
   * Every rule a new player must pass, and the document to store. Used before
   * the payment and again when adding.
   * @private
   */
  async _prepareNewPlayer({ firstName, lastName, email, emailType, guardian, dateOfBirth, gender, ageGroup, teamId, competitionId, password }, superAdminId) {
    // Verify teamId belongs to competitionId
    const competition = await this.competitionRepository.findById(competitionId);
    if (!competition) {
      throw new ValidationError('Competition not found');
    }

    const registeredTeam = this._findRegisteredTeam(competition, teamId);

    if (!registeredTeam) {
      throw new ValidationError('Team does not belong to the specified competition');
    }

    const canonicalTeamId = this._canonicalTeamId(registeredTeam, teamId);

    // Coach populated: the transaction carries the coach's name
    const team = await this.teamRepository.findById(canonicalTeamId, {
      populate: { path: 'coach', select: 'firstName lastName' }
    });
    if (!team) {
      throw new NotFoundError('Team not found');
    }

    // Validate age group is available for the competition
    const validAgeGroup = (competition.ageGroups || []).some(
      ag => ag.gender === gender && ag.ageGroup === ageGroup
    );
    
    if (!validAgeGroup) {
      throw new ValidationError(`Age group ${ageGroup} for ${gender} is not available in this competition`);
    }

    // The meet's per-age-group cap applies here too: it is a rule of the
    // Team Championship, not a registration-window permission.
    if (!hasRoomInSquad(competition.maxTeamSize, registeredTeam.players, gender, ageGroup)) {
      throw new ValidationError(
        `This competition allows at most ${competition.maxTeamSize} players per age group, `
        + `and ${team.name}'s ${gender} ${ageGroup} is full`
      );
    }

    // The COP age rule: the age group must be theirs or a higher one.
    assertAgeGroup({ player: { firstName, lastName, dateOfBirth }, gender, ageGroup, competition });

    // The same three choices as self-registration. Only a player's own
    // address must be unique; a guardian's may be shared by siblings.
    const kind = emailType || 'self';
    if (!EMAIL_TYPES.includes(kind)) {
      throw new ValidationError(`emailType must be one of: ${EMAIL_TYPES.join(', ')}`);
    }
    const address = kind === 'none' ? undefined : String(email || '').trim().toLowerCase();
    if (kind !== 'none' && !address) {
      throw new ValidationError('Email is required');
    }
    if (kind !== 'self' && !(guardian?.name && guardian?.phone)) {
      throw new ValidationError('Parent/guardian name and phone are required for a player without their own email');
    }
    if (kind === 'self' && await this.playerRepository.isEmailTaken(address)) {
      throw new ValidationError('Player with this email already exists');
    }

    const playerDoc = {
      firstName,
      lastName,
      emailType: kind,
      ...(address ? { email: address } : {}),
      ...(kind !== 'self' ? { guardian: { name: guardian.name, relation: guardian.relation || null, phone: guardian.phone } } : {}),
      dateOfBirth,
      gender,
      ageGroup, // Add age group to player document
      team: canonicalTeamId,
      // A new player, so no team holds them anywhere: this team's at the
      // meet's level from the start (Player.levelTeams — final per level).
      ...(competition.level ? {
        levelTeams: [{
          level: competition.level,
          team: canonicalTeamId,
          setAt: new Date(),
          setBy: superAdminId || null,
          setByType: 'superadmin',
          via: 'superadmin-add-player',
        }],
      } : {}),
      password
    };

    return { competition, team, playerDoc, address };
  }

  /**
   * Add a new player to a team's entry.
   *
   * The player, the squad place and the Transaction are one database
   * transaction: with a payment, the unique `razorpay_payment_id` then lets the
   * browser and the webhook race and still add the player exactly once.
   * Needs a replica set, which production and Atlas are.
   *
   * @param {Object} playerData - the form
   * @param {string} superAdminId
   * @param {{amount: number, metadata: Object}} [payment] - the verified payment
   */
  async addPlayer(playerData, superAdminId, payment = { amount: 0, metadata: {} }) {
    const { firstName, lastName, gender, ageGroup, competitionId, apparatus } = playerData;
    const { competition, team, playerDoc, address } = await this._prepareNewPlayer(playerData, superAdminId);

    // Competition II / III come from the qualification engine, never
    // from this form (docs/archive/qualification-plan.md) — except on a legacy meet.
    const entryApparatus = { ...(apparatus || {}) };
    if (!competition.legacyFinals) {
      delete entryApparatus.competition_2;
      delete entryApparatus.competition_3;
    }

    let player;
    await mongoose.connection.transaction(async (session) => {
      // Note: Team model doesn't have a players array - players reference teams
      // The team-player relationship is maintained through the player.team field
      // and the competition.registeredTeams.players array
      [player] = await this.playerRepository.create([playerDoc], { session });

      const entered = await this.competitionRepository.addPlayerToRegistration(
        competitionId,
        team._id,
        { player: player._id, ageGroup, gender, apparatus: entryApparatus },
        {
          session,
          // Settled by the Super Admin's own add-a-player payment (its
          // Transaction holds the amount): if the team is reopened later, this
          // player is not charged again (owner, 2026-11-17).
          paidEntry: { player: player._id, amount: 0, paidAt: new Date() },
        }
      );
      if (!entered) throw new ValidationError('Team does not belong to the specified competition');

      await this.transactionRepository.create([{
        source: 'superadmin',
        type: 'player_add',
        amount: payment.amount,
        competition: competitionId,
        team: team._id,
        coach: team.coach?._id,
        player: player._id,
        paymentStatus: 'completed',
        description: `Player ${firstName} ${lastName} added by super admin to ${ageGroup} ${gender}`,
        metadata: {
          coachName: fullName(team.coach) || 'Unknown Coach',
          addedBy: 'Super Admin',
          teamName: team.name,
          ...payment.metadata
        }
      }], { session });
    });

    // The Player ID goes where self-registration would send it: the
    // player's or guardian's email, or — with no email — the team's coach.
    const otp = this.authenticationService?.otpService;
    if (address) {
      otp?.notifyPlayerLoginIds?.(address, [player], 'registered');
    } else if (team.coach?._id) {
      otp?.notifyCoachOfPlayerId?.(team.coach._id, player, 'joined-team', team.name);
    }

    return {
      id: player._id,
      firstName: player.firstName,
      lastName: player.lastName,
      email: player.email,
      loginId: player.loginId,
      team: team._id,
      ageGroup: ageGroup,
      gender: gender
    };
  }
}

module.exports = SuperAdminService;
