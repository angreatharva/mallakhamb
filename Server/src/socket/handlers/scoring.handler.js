/**
 * Scoring Event Handler
 * 
 * Handles Socket.IO events related to scoring operations.
 * Validates permissions and delegates to ScoringService.
 * 
 * Requirements: 4.3, 4.4, 4.5
 */

const EventTypes = require('../events/event-types');
const { alternateRoomId } = require('../../utils/data/scoring-room.util');
const {
  isCompetitionLocked,
  mayBypassCompetitionLock,
  lockedMessage,
  lockInstant,
} = require('../../utils/security/competition-lock.util');

class ScoringHandler {
  /**
   * Create a scoring handler
   * @param {SocketManager} socketManager - Socket manager instance
   * @param {ScoringService} scoringService - Scoring service
   * @param {AuthorizationService} authorizationService - Authorization service
   * @param {Logger} logger - Logger instance
   * @param {JudgeService} [judgeService]
   * @param {CompetitionRepository} [competitionRepository] - for the end-date lock
   */
  constructor(
    socketManager,
    scoringService,
    authorizationService,
    logger,
    judgeService = null,
    competitionRepository = null
  ) {
    this.socketManager = socketManager;
    this.scoringService = scoringService;
    this.authorizationService = authorizationService;
    this.logger = logger;
    this.judgeService = judgeService;
    this.competitionRepository = competitionRepository;
  }

  /**
   * Refuse a live broadcast into a meet that has closed.
   *
   * The socket path does not persist anything — `handleScoreUpdate` says so,
   * and POST /public/save-score is where slips are actually written — so this
   * is not the lock's load-bearing half. It is here because a panel screen that
   * keeps accepting and relaying marks into a frozen competition tells four
   * judges their work is being recorded when the HTTP save behind it is
   * answering 423. Better to refuse in the place the judge is looking.
   *
   * The meet comes from `socket.competitionId`, stamped from the JWT at
   * handshake (`socket.manager.js`), NOT from the room id: rooms are
   * `scoring_{gender}_{ageGroup}_{competitionType}` and name no competition at
   * all.
   *
   * Fails OPEN when the competition cannot be determined or read — an
   * unresolvable meet must not silently kill a live panel, and the write this
   * broadcast accompanies is refused by the HTTP guard regardless.
   *
   * @param {Socket} socket
   * @throws {Error} when the competition has locked
   */
  async assertCompetitionUnlocked(socket) {
    // Same wiring check the HTTP guard makes: a harness that hands this class a
    // stub repository leaves the lock inert here rather than throwing into
    // every live broadcast.
    if (typeof this.competitionRepository?.findById !== 'function') return;
    if (mayBypassCompetitionLock(null, socket.userType)) return;

    const competitionId = socket.competitionId;
    if (!competitionId) return;

    let competition;
    try {
      competition = await this.competitionRepository.findById(competitionId, {
        select: 'name endDate',
      });
    } catch (error) {
      this.logger.warn('Competition lock: could not read competition for socket write', {
        competitionId: String(competitionId),
        error: error.message,
      });
      return;
    }

    if (!competition || !isCompetitionLocked(competition)) return;

    this.logger.warn('Competition lock: socket write refused, competition has closed', {
      competitionId: String(competitionId),
      competitionName: competition.name,
      lockedSince: lockInstant(competition)?.toISOString(),
      userId: socket.userId,
      userType: socket.userType,
    });

    throw new Error(lockedMessage(competition, lockInstant(competition)));
  }

  /**
   * Register all scoring event handlers
   */
  register() {
    // Register join scoring room handler
    this.socketManager.registerEventHandler(
      EventTypes.JOIN_SCORING_ROOM,
      this.handleJoinScoringRoom.bind(this)
    );

    // Register leave scoring room handler
    this.socketManager.registerEventHandler(
      EventTypes.LEAVE_SCORING_ROOM,
      this.handleLeaveScoringRoom.bind(this)
    );

    // Register score update handler
    this.socketManager.registerEventHandler(
      EventTypes.SCORE_UPDATE,
      this.handleScoreUpdate.bind(this)
    );

    /*
     * `score_update_request` is gone. It called
     * `judgeService.updateIndividualScore`, which revised a flat score document
     * the Score schema has no paths for — so it could only ever have thrown.
     * The retired HTTP twins are documented in judge.routes.js. Live slip
     * revision goes through POST /api/judge/scores/save like every other write.
     */

    // Register scores saved handler
    this.socketManager.registerEventHandler(
      EventTypes.SCORES_SAVED,
      this.handleScoresSaved.bind(this)
    );

    // Time Keeper: relay a stopped performance time to the Scorer's sheet
    this.socketManager.registerEventHandler(
      EventTypes.TIME_RECORD,
      this.handleTimeRecord.bind(this)
    );

    // Scorer: the sheet took the time, so the Time Keeper may show "sent"
    this.socketManager.registerEventHandler(
      EventTypes.TIME_RECEIVED,
      this.handleTimeReceived.bind(this)
    );

    this.logger.info('Scoring event handlers registered');
  }

  /**
   * Handle join scoring room event
   * @param {Socket} socket - Socket.IO socket instance
   * @param {Object} data - Event data { roomId }
   */
  async handleJoinScoringRoom(socket, data) {
    const { roomId } = data;

    if (!roomId) {
      throw new Error('Room ID required');
    }

    // HIGH-5: room access was gated on ROLE alone, so any authenticated judge
    // could join any scoring room — including one for a competition, gender or
    // age group they are not assigned to. Admins and superadmins legitimately
    // observe every room and have no per-category assignment, so they keep
    // blanket access; judges are held to their actual assignments.
    const validator = async (socket, roomId) => {
      if (['admin', 'superadmin'].includes(socket.userType)) {
        return true;
      }
      if (socket.userType !== 'judge') {
        return false;
      }
      if (!String(roomId).startsWith('scoring_')) {
        // Non-scoring rooms keep the previous role-based behaviour.
        return true;
      }
      return this.socketManager.isJudgeAuthorizedForRoom(socket, roomId);
    };

    // Join the room with validation
    const joined = await this.socketManager.joinRoom(socket, roomId, validator);

    if (joined) {
      // Notify client
      socket.emit(EventTypes.ROOM_JOINED, {
        roomId,
        message: 'Successfully joined scoring room'
      });
    }
  }

  /**
   * Handle leave scoring room event
   * @param {Socket} socket - Socket.IO socket instance
   * @param {Object} data - Event data { roomId }
   */
  async handleLeaveScoringRoom(socket, data) {
    const { roomId } = data;

    if (!roomId) {
      throw new Error('Room ID required');
    }

    this.socketManager.leaveRoom(socket, roomId);

    // Notify client
    socket.emit(EventTypes.ROOM_LEFT, {
      roomId,
      message: 'Successfully left scoring room'
    });
  }

  /**
   * Handle score update event
   * @param {Socket} socket - Socket.IO socket instance
   * @param {Object} data - Event data { roomId, playerId, judgeType, score, ... }
   */
  async handleScoreUpdate(socket, data) {
    // Validate user is a judge
    if (socket.userType !== 'judge') {
      throw new Error('Only judges can update scores');
    }

    await this.assertCompetitionUnlocked(socket);

    const { roomId, playerId, teamId, judgeType, judgeNo, score, notes, breakdown, playerName } = data;

    // Validate required fields
    if (!roomId || !playerId || !judgeType || score === undefined) {
      throw new Error('Missing required fields: roomId, playerId, judgeType, score');
    }

    // Room format is scoring_{gender}_{ageGroup}_{competitionType} — not competitionId.
    const isScoringRoom = String(roomId).startsWith('scoring_');
    if (isScoringRoom) {
      // HIGH-5: this branch previously performed NO authorization at all, so any
      // authenticated judge could broadcast a forged slip into any panel's live
      // review screen. Membership is now checked against the judge's actual
      // assignment, using the same predicate as auto-join.
      const authorized = await this.socketManager.isJudgeAuthorizedForRoom(socket, roomId);
      if (!authorized) {
        throw new Error('Not authorized to score in this category');
      }
    } else {
      const competitionId = roomId.split('_')[0];
      const hasPermission = await this.authorizationService.canJudgeScore(
        socket.userId,
        competitionId
      );
      if (!hasPermission) {
        throw new Error('Not authorized to score in this competition');
      }
    }

    // HIGH-5: stamp the role from the SOCKET identity, not the payload —
    // mirroring what Phase 1.2 did for the HTTP path in admin.controller.js.
    const assignedJudgeType =
      (socket.judgeTypeByRoom && socket.judgeTypeByRoom.get(roomId)) || socket.judgeType || null;
    // No judge broadcasts another judge's slip, the Senior Judge included
    // (user rule 2026-11-09) — the HTTP save refuses it the same way.
    if (data.overrideBySenior && assignedJudgeType && judgeType && judgeType !== assignedJudgeType) {
      throw new Error("A judge can only change their own score");
    }
    const effectiveJudgeType = assignedJudgeType || judgeType;

    const payload = {
      playerId,
      playerName,
      judgeType: effectiveJudgeType,
      judgeNo: judgeNo || data.judgeNo || null,
      score,
      breakdown,
      teamId: teamId || null,
      judgeId: socket.userId,
      /*
       * WHICH PERFORMANCE THIS MARK IS FOR.
       *
       * A score's identity is (player, apparatus) — somebody entered for three
       * apparatus performs three times and earns three separate scores — and
       * the client has always sent this. It was dropped here, so every listener
       * saw `undefined` and `apparatusKey` resolved it to Pole: a Rope slip
       * landed on the athlete's Pole row in the scorer's live sheet.
       *
       * The room is `scoring_{gender}_{ageGroup}_{competitionType}` with no
       * apparatus in it, and now that a category holds one panel PER apparatus
       * that room carries all of them — so this field is the only thing telling
       * the Pole panel's live review that a mark belongs to Rope.
       */
      apparatus: data.apparatus || null,
      timestamp: new Date().toISOString()
    };

    // Broadcast score update to all users in the room except sender (real-time panel sync).
    // Persistence is handled by POST /public/save-score; socket is for live Panel Review.
    socket.to(roomId).emit(EventTypes.SCORE_UPDATED, payload);

    const altRoomId = this.getAltRoomId(roomId);
    if (altRoomId && altRoomId !== roomId) {
      socket.to(altRoomId).emit(EventTypes.SCORE_UPDATED, payload);
    }

    socket.emit(EventTypes.SCORE_SAVED, {
      playerId,
      teamId: teamId || null,
      score,
      broadcast: true
    });

    this.logger.info('Score update broadcast via Socket.IO', {
      roomId,
      altRoomId,
      playerId,
      teamId,
      judgeId: socket.userId,
      // The role actually broadcast, plus what the client claimed — a
      // divergence between these two is the signature of an impersonation
      // attempt and is worth being able to grep for.
      judgeType: effectiveJudgeType,
      claimedJudgeType: judgeType,
      score,
      hasBreakdown: !!breakdown
    });
  }

  /**
   * The alternate room-id form (competition_1 <-> Competition I).
   *
   * Delegates to `utils/data/scoring-room.util`. The chain that used to live
   * here replaced `Competition I` before `Competition III`, so a Competition III
   * room came back as `..._competition_1II` — a room with no members — and the
   * broadcast to it went nowhere silently. The shared helper tests the display
   * values longest-first.
   *
   * @param {string} roomId - Room ID
   * @returns {string|null} Alternate room ID
   */
  getAltRoomId(roomId) {
    return alternateRoomId(roomId);
  }

  /**
   * Handle a Time Keeper's stopped time.
   *
   * Relay only — nothing is written here. The time lands in the Time field of
   * that athlete's row on the Scorer's sheet, and is saved with the sheet like
   * a typed one, deductions and all. Only someone seated as Time Keeper in the
   * category may send one; the check reads every seat the person holds in the
   * room, since one room carries all of a category's apparatus panels.
   *
   * @param {Socket} socket
   * @param {Object} data - { roomId, playerId, teamId, apparatus, seconds }
   */
  async handleTimeRecord(socket, data) {
    if (socket.userType !== 'judge') {
      throw new Error('Only a Time Keeper can record a time');
    }

    await this.assertCompetitionUnlocked(socket);

    const { roomId, playerId, teamId, apparatus } = data || {};
    const seconds = Number(data?.seconds);

    if (!roomId || !String(roomId).startsWith('scoring_') || !playerId) {
      throw new Error('Missing required fields: roomId, playerId');
    }
    // Whole seconds, as the timer shows them. An hour is far past any routine
    // and catches a runaway timer or a malformed payload.
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) {
      throw new Error('Time must be a whole number of seconds');
    }

    // How often and how long the stopwatch was held (user rule 2026-12-14);
    // shown to the Scorer only. Older Time Keeper screens send neither.
    const pauses = Number(data?.pauses ?? 0);
    const pausedSeconds = Number(data?.pausedSeconds ?? 0);
    if (!Number.isInteger(pauses) || pauses < 0 || pauses > 1000
      || !Number.isInteger(pausedSeconds) || pausedSeconds < 0 || pausedSeconds > 3600) {
      throw new Error('Pauses must be whole numbers');
    }

    const authorized = await this.socketManager.isJudgeAuthorizedForRoom(socket, roomId);
    const seats = socket.judgeTypesByRoom?.get(roomId);
    if (!authorized || !seats || !seats.has('Time Keeper')) {
      throw new Error('Only the Time Keeper of this category can record a time');
    }

    const payload = {
      playerId,
      teamId: teamId || null,
      apparatus: apparatus || null,
      seconds,
      pauses,
      pausedSeconds,
      timeKeeperName: socket.judgeName || null,
      recordedBy: socket.userId,
      timestamp: new Date().toISOString(),
    };

    socket.to(roomId).emit(EventTypes.TIME_RECORDED, payload);
    const altRoomId = this.getAltRoomId(roomId);
    if (altRoomId && altRoomId !== roomId) {
      socket.to(altRoomId).emit(EventTypes.TIME_RECORDED, payload);
    }
    // Only for a page opened before TIME_RECEIVED existed, which would wait for
    // this forever. Today's page ignores it: relaying is not receiving.
    socket.emit(EventTypes.TIME_RECORDED, { ...payload, ack: true });

    this.logger.info('Time recorded and relayed', {
      roomId, altRoomId, playerId, teamId, apparatus, seconds, judgeId: socket.userId,
    });
  }

  /**
   * The Scorer's sheet took a time: tell the Time Keeper's screen.
   * @param {Socket} socket
   * @param {Object} data - { roomId, playerId, teamId, apparatus, seconds }
   */
  async handleTimeReceived(socket, data) {
    const { roomId, playerId, teamId, apparatus, seconds } = data || {};
    if (!String(roomId || '').startsWith('scoring_') || !playerId || !Number.isInteger(seconds)) {
      throw new Error('Missing required fields: roomId, playerId, seconds');
    }
    const authorized = socket.userType === 'judge'
      && await this.socketManager.isJudgeAuthorizedForRoom(socket, roomId);
    if (!authorized || !socket.judgeTypesByRoom?.get(roomId)?.has('Scorer')) {
      throw new Error('Only the Scorer of this category can confirm a time');
    }

    const payload = { playerId, teamId: teamId || null, apparatus: apparatus || null, seconds };
    socket.to(roomId).emit(EventTypes.TIME_RECEIVED, payload);
    const altRoomId = this.getAltRoomId(roomId);
    if (altRoomId && altRoomId !== roomId) {
      socket.to(altRoomId).emit(EventTypes.TIME_RECEIVED, payload);
    }
  }

  /**
   * Handle scores saved event
   * @param {Socket} socket - Socket.IO socket instance
   * @param {Object} data - Event data { roomId, playerId, scores }
   */
  async handleScoresSaved(socket, data) {
    // Validate user is a judge, admin, or superadmin
    if (!['judge', 'admin', 'superadmin'].includes(socket.userType)) {
      throw new Error('Not authorized to save scores');
    }

    await this.assertCompetitionUnlocked(socket);

    const { roomId, playerId, scores } = data;

    // Validate required fields
    if (!roomId || !playerId || !scores) {
      throw new Error('Missing required fields: roomId, playerId, scores');
    }

    // Extract competition ID from room ID
    const competitionId = roomId.split('_')[0];

    // Validate user has permission
    if (socket.userType === 'judge') {
      const hasPermission = await this.authorizationService.canJudgeScore(
        socket.userId,
        competitionId
      );

      if (!hasPermission) {
        throw new Error('Not authorized to save scores in this competition');
      }
    }

    const payload = {
      playerId,
      scores,
      savedBy: socket.userId,
      savedByType: socket.userType,
      timestamp: new Date().toISOString()
    };

    // Broadcast scores saved notification to all users in the room
    this.socketManager.emitToRoom(roomId, EventTypes.SCORES_SAVED_NOTIFICATION, payload);
    
    const altRoomId = this.getAltRoomId(roomId);
    if (altRoomId && altRoomId !== roomId) {
      this.socketManager.emitToRoom(altRoomId, EventTypes.SCORES_SAVED_NOTIFICATION, payload);
    }

    this.logger.info('Scores saved notification broadcasted', {
      roomId,
      playerId,
      savedBy: socket.userId,
      savedByType: socket.userType
    });
  }

}

module.exports = ScoringHandler;
