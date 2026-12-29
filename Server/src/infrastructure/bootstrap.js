const container = require('./di-container');
const configManager = require('../config/config-manager');
const Logger = require('./logger');

const PlayerRepository = require('../repositories/player.repository');
const CoachRepository = require('../repositories/coach.repository');
const AdminRepository = require('../repositories/admin.repository');
const JudgeRepository = require('../repositories/judge.repository');
const JudgeAccountRepository = require('../repositories/judge-account.repository');
const CompetitionRepository = require('../repositories/competition.repository');
const TeamRepository = require('../repositories/team.repository');
const ScoreRepository = require('../repositories/score.repository');
const TransactionRepository = require('../repositories/transaction.repository');
const AuditLogRepository = require('../repositories/audit-log.repository');
const CorrectionService = require('../services/superadmin/correction.service');
const PerformanceOrderRepository = require('../repositories/performance-order.repository');
const TieBreakDrawRepository = require('../repositories/tie-break-draw.repository');
const WalkInRegistrationRepository = require('../repositories/walk-in-registration.repository');
const RefreshTokenRepository = require('../repositories/refresh-token.repository');
const AccountRequestRepository = require('../repositories/account-request.repository');

const CacheService = require('../services/cache/cache.service');
const CacheWarmer = require('../services/cache/cache-warmer');
const EmailService = require('../services/email/email.service');
const TokenService = require('../services/auth/token.service');
const OTPService = require('../services/auth/otp.service');
const PasswordResetLog = require('../services/auth/password-reset-log.service');
const AuthenticationService = require('../services/auth/authentication.service');
const AccountService = require('../services/auth/account.service');
const AccountRequestService = require('../services/auth/account-request.service');
const AuthorizationService = require('../services/auth/authorization.service');
const PlayerService = require('../services/user/player.service');
const CoachService = require('../services/user/coach.service');
const CoachPlayerService = require('../services/user/coach-player.service');
const PlayerTeamService = require('../services/team/player-team.service');
const QualificationService = require('../services/scoring/qualification.service');
const QualificationRepository = require('../repositories/qualification.repository');
const createQualificationController = require('../controllers/qualification.controller');
const PlayerTeamAdminService = require('../services/team/player-team-admin.service');
const PlayerTeamConflictRepository = require('../repositories/player-team-conflict.repository');
const createPlayerTeamAdminController = require('../controllers/player-team-admin.controller');
const AdminService = require('../services/user/admin.service');
const PublicService = require('../services/public/public.service');
const StatsService = require('../services/stats/stats.service');
const SuperAdminService = require('../services/user/super-admin.service');
const JudgeAccountService = require('../services/user/judge-account.service');
const JudgePanelService = require('../services/user/judge-panel.service');
const CompetitionService = require('../services/competition/competition.service');
const CompetitionStatusService = require('../services/competition/competition-status.service');
const RegistrationService = require('../services/competition/registration.service');
const PerformanceOrderService = require('../services/competition/performance-order.service');
const EntriesLotsExportService = require('../services/export/entries-lots-export.service');
const TeamService = require('../services/team/team.service');
const ScoringService = require('../services/scoring/scoring.service');
const CalculationService = require('../services/scoring/calculation.service');
const TieBreakDrawService = require('../services/scoring/tie-break-draw.service');
const WalkInService = require('../services/walk-in/walk-in.service');
const OcrClient = require('../services/walk-in/ocr.client');
const PlaceLookupService = require('../services/competition/place-lookup.service');
const PaymentService = require('../services/payment/payment.service');

const createCompetitionController = require('../controllers/competition.controller');
const createTeamController = require('../controllers/team.controller');
const HealthController = require('../controllers/health.controller');
const createCoachController = require('../controllers/coach.controller');
const createAdminController = require('../controllers/admin.controller');
const createPublicController = require('../controllers/public.controller');
const createStatsController = require('../controllers/stats.controller');
const createAuthController = require('../controllers/auth.controller');
const createAccountRequestController = require('../controllers/account-request.controller');
const createCoachPlayerController = require('../controllers/coach-player.controller');
const createPlayerController = require('../controllers/player.controller');
const createJudgeController = require('../controllers/judge.controller');
const createSuperAdminController = require('../controllers/super-admin.controller');
const createPaymentController = require('../controllers/payment.controller');
const createPerformanceOrderController = require('../controllers/performance-order.controller');
const createTieBreakDrawController = require('../controllers/tie-break-draw.controller');
const createWalkInController = require('../controllers/walk-in.controller');

const HealthMonitor = require('./health-monitor');
const { createMetrics } = require('./prometheus/registry');
const GracefulShutdownHandler = require('./graceful-shutdown');
const DatabaseConnection = require('./database/connection');

const SocketManager = require('../socket/socket.manager');
const ScoringHandler = require('../socket/handlers/scoring.handler');
const NotificationHandler = require('../socket/handlers/notification.handler');
const RequestCoalescingMiddleware = require('../middleware/request-coalescing.middleware');

// Phase 2A — Redis + token invalidation
const RedisClient = require('./redis-client');
const TokenInvalidationService = require('../services/auth/token-invalidation.service');
// Participation certificates (docs/participation-certificates-plan.md). Required
// here, not lazily, so their models are registered before index reconciliation.
const CertificateService = require('../services/certificates/certificate.service');
const CertificateTemplateService = require('../services/certificates/certificate-template.service');
const CertificateMailService = require('../services/certificates/certificate-mail.service');
const { setTokenInvalidationService } = require('../utils/security/token-invalidation.util');


/**
 * Hands a service the one writer of a player's team per level. Set after
 * construction so the services' signatures (and every test that builds them
 * by hand) stay as they were; a service built without it skips the rule.
 */
/** Admin edits made from Management can be undone from History. */
function withSuperAdminUndo(c, service) {
  c.resolve('correctionService').registerUndo('admin', (actor, id, values, reason) =>
    service.updateAdmin(id, { ...values, reason }, actor.id));
  return service;
}

function withPlayerTeams(c, service) {
  service.playerTeamService = c.resolve('playerTeamService');
  return service;
}

/**
 * Scores and draws trigger the finals' recompute; resolved on first use so
 * the qualification service (which reads scores) is not a constructor cycle.
 */
function withQualification(c, service) {
  Object.defineProperty(service, 'qualificationService', {
    get: () => c.resolve('qualificationService'), configurable: true,
  });
  return service;
}

/**
 * Every score write and lock nudges the certificate reconciler (debounced).
 * Resolved lazily, so harnesses that never touch certificates are unchanged.
 */
function withCertificates(c, service) {
  service.certificates = {
    nudge: (competitionId) => {
      if (c.has && !c.has('certificateService')) return;
      c.resolve('certificateService').nudge(competitionId);
    },
  };
  return service;
}

function bootstrap() {
  configManager.load();
  container.register('config', () => configManager, 'singleton');
  container.register('logger', (c) => new Logger(c.resolve('config')), 'singleton');
  // Prometheus registry for GET /metrics (deploy/monitoring/PLAN.md). Passed as
  // an optional LAST argument to each instrumented class, which defaults to a
  // no-op, so every harness that builds those classes without it still works.
  container.register('metrics', (c) => createMetrics({ logger: c.resolve('logger') }), 'singleton');
  container.register('databaseConnection', (c) => new DatabaseConnection(c.resolve('config'), c.resolve('logger'), c.resolve('metrics')), 'singleton');
  container.register('emailService', (c) => new EmailService(c.resolve('config'), c.resolve('logger'), c.resolve('metrics')), 'singleton');
  container.register('healthMonitor', (c) => new HealthMonitor(c.resolve('config'), c.resolve('logger'), c.resolve('emailService')), 'singleton');
  container.register('gracefulShutdownHandler', (c) => new GracefulShutdownHandler(c.resolve('logger'), c.resolve('config')), 'singleton');
  container.register('requestCoalescingMiddleware', (c) => new RequestCoalescingMiddleware(c.resolve('logger')), 'singleton');

  // --- Redis + Token Invalidation (Phase 2A, Item 2.4) ---
  container.register('redisClient', (c) => new RedisClient(c.resolve('config'), c.resolve('logger')), 'singleton');
  container.register('tokenInvalidationService', (c) => {
    // Logouts are written through to MongoDB and reloaded on start, so a
    // restart, deploy or failover no longer forgets them (security audit
    // 2026-10-31, M4). Required lazily so importing bootstrap never touches it.
    const SessionRevocation = require('../models/SessionRevocation');
    const store = {
      load: async (now) => {
        await SessionRevocation.deleteMany({ expiresAt: { $lte: now } });
        return SessionRevocation.find({ expiresAt: { $gt: now } }).lean();
      },
      save: (id, revokedAt, expiresAt) => SessionRevocation.updateOne(
        { _id: id },
        { $max: { revokedAt }, $set: { expiresAt } },
        { upsert: true }
      ),
    };
    const svc = new TokenInvalidationService(c.resolve('redisClient'), c.resolve('logger'), store);
    // Wire the shim so existing sync callers get the service
    setTokenInvalidationService(svc);
    return svc;
  }, 'singleton');

  container.register('playerRepository', (c) => new PlayerRepository(c.resolve('logger')), 'singleton');
  container.register('coachRepository', (c) => new CoachRepository(c.resolve('logger')), 'singleton');
  container.register('adminRepository', (c) => new AdminRepository(c.resolve('logger')), 'singleton');
  container.register('judgeRepository', (c) => new JudgeRepository(c.resolve('logger')), 'singleton');
  // The judge as a PERSON. `judgeRepository` above serves panel assignments;
  // the two are different collections and must not be swapped by mistake.
  container.register('judgeAccountRepository', (c) => new JudgeAccountRepository(c.resolve('logger')), 'singleton');
  container.register('competitionRepository', (c) => new CompetitionRepository(c.resolve('logger')), 'singleton');
  container.register('teamRepository', (c) => new TeamRepository(c.resolve('logger')), 'singleton');
  container.register('scoreRepository', (c) => new ScoreRepository(c.resolve('logger')), 'singleton');
  container.register('transactionRepository', (c) => new TransactionRepository(c.resolve('logger')), 'singleton');
  container.register('auditLogRepository', (c) => new AuditLogRepository(c.resolve('logger')), 'singleton');
  container.register('qualificationRepository', (c) => new QualificationRepository(c.resolve('logger')), 'singleton');
  container.register('playerTeamConflictRepository', (c) => new PlayerTeamConflictRepository(c.resolve('logger')), 'singleton');
  container.register('performanceOrderRepository', (c) => new PerformanceOrderRepository(c.resolve('logger')), 'singleton');
  container.register('tieBreakDrawRepository', (c) => new TieBreakDrawRepository(c.resolve('logger')), 'singleton');
  container.register('walkInRegistrationRepository', (c) => new WalkInRegistrationRepository(c.resolve('logger')), 'singleton');
  container.register('refreshTokenRepository', (c) => new RefreshTokenRepository(c.resolve('logger')), 'singleton');
  container.register('accountRequestRepository', (c) => new AccountRequestRepository(c.resolve('logger')), 'singleton');

  container.register('cacheService', (c) => new CacheService(c.resolve('config'), c.resolve('logger')), 'singleton');
  container.register('tokenService', (c) => new TokenService(
    c.resolve('config'),
    c.resolve('logger'),
    c.resolve('refreshTokenRepository'),
  ), 'singleton');
  // The Password Help Desk's reset-request log (docs/participation-certificates-plan.md, Part B).
  container.register('passwordResetLog', (c) => new PasswordResetLog({
    config: c.resolve('config'),
    logger: c.resolve('logger'),
  }), 'singleton');
  container.register('otpService', (c) => {
    const service = new OTPService(
      c.resolve('config'),
      c.resolve('logger'),
      c.resolve('playerRepository'),
      c.resolve('coachRepository'),
      c.resolve('adminRepository'),
      c.resolve('emailService'),
      c.resolve('judgeRepository'),
      c.resolve('judgeAccountRepository')
    );
    service.resetLog = c.resolve('passwordResetLog');
    return service;
  }, 'singleton');
  container.register('authenticationService', (c) => new AuthenticationService(
    c.resolve('playerRepository'),
    c.resolve('coachRepository'),
    c.resolve('adminRepository'),
    c.resolve('judgeRepository'),
    c.resolve('competitionRepository'),
    c.resolve('tokenService'),
    c.resolve('otpService'),
    c.resolve('logger'),
    c.resolve('judgeAccountRepository'),
    c.resolve('metrics')
  ), 'singleton');
  container.register('accountService', (c) => new AccountService({
    playerRepository: c.resolve('playerRepository'),
    coachRepository: c.resolve('coachRepository'),
    adminRepository: c.resolve('adminRepository'),
    judgeAccountRepository: c.resolve('judgeAccountRepository'),
    accountRequestRepository: c.resolve('accountRequestRepository'),
    tokenService: c.resolve('tokenService'),
    otpService: c.resolve('otpService'),
    config: c.resolve('config'),
    logger: c.resolve('logger'),
  }), 'singleton');
  container.register('accountRequestService', (c) => new AccountRequestService({
    accountRequestRepository: c.resolve('accountRequestRepository'),
    playerRepository: c.resolve('playerRepository'),
    teamRepository: c.resolve('teamRepository'),
    auditLogRepository: c.resolve('auditLogRepository'),
    accountService: c.resolve('accountService'),
    tokenService: c.resolve('tokenService'),
    logger: c.resolve('logger'),
  }), 'singleton');
  container.register('authorizationService', (c) => new AuthorizationService(
    c.resolve('playerRepository'),
    c.resolve('coachRepository'),
    c.resolve('adminRepository'),
    c.resolve('judgeRepository'),
    c.resolve('competitionRepository'),
    c.resolve('logger'),
    c.resolve('judgeAccountRepository')
  ), 'singleton');
  container.register('paymentService', (c) => new PaymentService(c.resolve('config'), c.resolve('logger'), c.resolve('transactionRepository'), c.resolve('competitionRepository'), c.resolve('metrics'), c.resolve('superAdminService')), 'singleton');

  // A player's team at each level — final; every join/registration/entry path
  // goes through it (docs/archive/team-per-level-plan.md).
  container.register('playerTeamService', (c) => new PlayerTeamService({
    playerRepository: c.resolve('playerRepository'),
    teamRepository: c.resolve('teamRepository'),
    auditLogRepository: c.resolve('auditLogRepository'),
    otpService: c.resolve('otpService'),
    logger: c.resolve('logger'),
  }), 'singleton');
  container.register('playerService', (c) => withPlayerTeams(c, new PlayerService(
    c.resolve('playerRepository'),
    c.resolve('teamRepository'),
    c.resolve('logger'),
    c.resolve('cacheService'),
    c.resolve('authenticationService'),
    c.resolve('competitionRepository')
  )), 'singleton');
  container.register('coachService', (c) => withPlayerTeams(c, new CoachService(
    c.resolve('coachRepository'),
    c.resolve('teamRepository'),
    c.resolve('logger'),
    c.resolve('cacheService'),
    c.resolve('authenticationService'),
    c.resolve('competitionRepository'),
    c.resolve('playerRepository'),
    c.resolve('config'),
    c.resolve('transactionRepository')
  )), 'singleton');
  container.register('coachPlayerService', (c) => withPlayerTeams(c, new CoachPlayerService({
    coachRepository: c.resolve('coachRepository'),
    competitionRepository: c.resolve('competitionRepository'),
    playerRepository: c.resolve('playerRepository'),
    teamRepository: c.resolve('teamRepository'),
    auditLogRepository: c.resolve('auditLogRepository'),
    otpService: c.resolve('otpService'),
    config: c.resolve('config'),
    logger: c.resolve('logger'),
  })), 'singleton');
  container.register('placeLookupService', (c) => new PlaceLookupService({ config: c.resolve('config'), logger: c.resolve('logger') }), 'singleton');
  container.register('ocrClient', (c) => new OcrClient({ config: c.resolve('config'), logger: c.resolve('logger') }), 'singleton');
  // One reopen rule for Fix → Entries and the walk-in desk (docs/walk-in-desk-v2-plan.md).
  container.register('teamReopenService', (c) => {
    const TeamReopenService = require('../services/registration/team-reopen.service');
    return new TeamReopenService({
      competitionRepository: c.resolve('competitionRepository'),
      correctionService: c.resolve('correctionService'),
      teamRepository: c.resolve('teamRepository'),
      logger: c.resolve('logger'),
    });
  }, 'singleton');
  container.register('walkInExcelService', () => {
    const WalkInExcelService = require('../services/walk-in/excel.service');
    return new WalkInExcelService();
  }, 'singleton');
  container.register('walkInService', (c) => withPlayerTeams(c, new WalkInService({
    walkInRegistrationRepository: c.resolve('walkInRegistrationRepository'),
    competitionRepository: c.resolve('competitionRepository'),
    coachRepository: c.resolve('coachRepository'),
    teamRepository: c.resolve('teamRepository'),
    playerRepository: c.resolve('playerRepository'),
    adminRepository: c.resolve('adminRepository'),
    authenticationService: c.resolve('authenticationService'),
    coachService: c.resolve('coachService'),
    coachPlayerService: c.resolve('coachPlayerService'),
    teamReopenService: c.resolve('teamReopenService'),
    excelService: c.resolve('walkInExcelService'),
    auditLogRepository: c.resolve('auditLogRepository'),
    otpService: c.resolve('otpService'),
    ocrClient: c.resolve('ocrClient'),
    config: c.resolve('config'),
    logger: c.resolve('logger'),
  })), 'singleton');
  container.register('calculationService', (c) => new CalculationService(c.resolve('logger')), 'singleton');
  // Seating judges on panels. Registered before adminService because that one
  // delegates to it; resolve this directly for anything new.
  container.register('judgePanelService', (c) => new JudgePanelService({
    judgeRepository: c.resolve('judgeRepository'),
    judgeAccountRepository: c.resolve('judgeAccountRepository'),
    competitionRepository: c.resolve('competitionRepository'),
    logger: c.resolve('logger'),
  }), 'singleton');

  container.register('adminService', (c) => withPlayerTeams(c, new AdminService({
    adminRepository: c.resolve('adminRepository'),
    playerRepository: c.resolve('playerRepository'),
    coachRepository: c.resolve('coachRepository'),
    competitionRepository: c.resolve('competitionRepository'),
    teamRepository: c.resolve('teamRepository'),
    judgeRepository: c.resolve('judgeRepository'),
    judgeAccountRepository: c.resolve('judgeAccountRepository'),
    scoreRepository: c.resolve('scoreRepository'),
    transactionRepository: c.resolve('transactionRepository'),
    calculationService: c.resolve('calculationService'),
    // Task 3.1: scoring moved to ScoringService; adminService delegates so
    // every existing caller and route keeps working. Judge seating moved out
    // the same way on 2026-09-22.
    scoringService: c.resolve('scoringService'),
    judgePanelService: c.resolve('judgePanelService'),
    socketManager: null,
    logger: c.resolve('logger'),
    cacheService: c.resolve('cacheService'),
    authenticationService: c.resolve('authenticationService'),
    // Read only by getSystemHealth, which used to hardcode 'healthy'.
    emailService: c.resolve('emailService'),
  })), 'singleton');
  container.register('publicService', (c) => new PublicService({
    competitionRepository: c.resolve('competitionRepository'),
    scoreRepository: c.resolve('scoreRepository'),
    adminService: c.resolve('adminService'),
    tieBreakDrawRepository: c.resolve('tieBreakDrawRepository'),
    logger: c.resolve('logger'),
  }), 'singleton');
  // The profile Stats tabs and the admin Judge fairness board (read-only).
  container.register('statsService', (c) => new StatsService({
    scoreRepository: c.resolve('scoreRepository'),
    competitionRepository: c.resolve('competitionRepository'),
    teamRepository: c.resolve('teamRepository'),
    judgeRepository: c.resolve('judgeRepository'),
    judgeAccountRepository: c.resolve('judgeAccountRepository'),
    publicService: c.resolve('publicService'),
    logger: c.resolve('logger'),
  }), 'singleton');
  container.register('competitionService', (c) => new CompetitionService(
    c.resolve('competitionRepository'),
    c.resolve('cacheService'),
    null,
    c.resolve('logger'),
    c.resolve('adminRepository')
  ), 'singleton');
  /*
   * Flips `status` to 'completed' at the instant a meet locks, so the stored
   * status and the read-only state are one fact. Started from server.js, not
   * here — resolving it must not arm a timer in the harnesses that build a
   * container without running a server.
   */
  container.register('competitionStatusService', (c) => new CompetitionStatusService(
    c.resolve('competitionRepository'),
    c.resolve('logger')
  ), 'singleton');
  // Participation certificates: issuing + public page + coach/admin lists,
  // the template library, and the Email coaches desk. The heartbeat is started
  // from server.js, never here (harnesses build containers without a server).
  container.register('certificateService', (c) => {
    const service = new CertificateService({
      config: c.resolve('config'),
      logger: c.resolve('logger'),
      correctionService: c.resolve('correctionService'),
      metrics: c.resolve('metrics'),
    });
    service.mail = new CertificateMailService({
      config: c.resolve('config'),
      logger: c.resolve('logger'),
      emailService: c.resolve('emailService'),
      certificateService: service,
      correctionService: c.resolve('correctionService'),
    });
    return service;
  }, 'singleton');
  container.register('certificateMailService', (c) => c.resolve('certificateService').mail, 'singleton');
  container.register('certificateTemplateService', (c) => new CertificateTemplateService({
    logger: c.resolve('logger'),
    correctionService: c.resolve('correctionService'),
  }), 'singleton');
  // The owner's correction record + History (docs/archive/superadmin-control-plan.md).
  container.register('correctionService', (c) => new CorrectionService({
    auditLogRepository: c.resolve('auditLogRepository'),
    adminRepository: c.resolve('adminRepository'),
    logger: c.resolve('logger'),
  }), 'singleton');
  container.register('competitionRequestService', (c) => {
    const CompetitionRequestService = require('../services/competition/competition-request.service');
    return new CompetitionRequestService({
      superAdminService: c.resolve('superAdminService'),
      authenticationService: c.resolve('authenticationService'),
      adminRepository: c.resolve('adminRepository'),
      emailService: c.resolve('emailService'),
      config: c.resolve('config'),
      logger: c.resolve('logger'),
    });
  }, 'singleton');
  container.register('superAdminService', (c) => withSuperAdminUndo(c, withPlayerTeams(c, new SuperAdminService({
    correctionService: c.resolve('correctionService'),
    authenticationService: c.resolve('authenticationService'),
    adminRepository: c.resolve('adminRepository'),
    coachRepository: c.resolve('coachRepository'),
    teamRepository: c.resolve('teamRepository'),
    judgeRepository: c.resolve('judgeRepository'),
    competitionRepository: c.resolve('competitionRepository'),
    competitionService: c.resolve('competitionService'),
    transactionRepository: c.resolve('transactionRepository'),
    playerRepository: c.resolve('playerRepository'),
    logger: c.resolve('logger'),
    config: c.resolve('config'),
  }))), 'singleton');
  // Phase 3: the owner edits any account (docs/archive/superadmin-control-plan.md).
  container.register('accountsAdminService', (c) => {
    const AccountsAdminService = require('../services/superadmin/accounts-admin.service');
    const service = new AccountsAdminService({
      correctionService: c.resolve('correctionService'),
      superAdminService: c.resolve('superAdminService'),
      competitionRepository: c.resolve('competitionRepository'),
      tokenService: c.resolve('tokenService'),
      logger: c.resolve('logger'),
    });
    for (const type of ['player', 'coach', 'judge']) {
      c.resolve('correctionService').registerUndo(type, (actor, id, values, reason) => service.undoFields(actor, type, id, values, reason));
    }
    return service;
  }, 'singleton');
  // Password Help Desk: Super Admin + Admin read reset codes, issue new ones,
  // set temporary passwords and fix emails (participation-certificates-plan.md, Part B).
  container.register('passwordHelpdeskService', (c) => {
    const PasswordHelpdeskService = require('../services/auth/password-helpdesk.service');
    return new PasswordHelpdeskService({
      config: c.resolve('config'),
      logger: c.resolve('logger'),
      otpService: c.resolve('otpService'),
      resetLog: c.resolve('passwordResetLog'),
      correctionService: c.resolve('correctionService'),
      accountsAdminService: c.resolve('accountsAdminService'),
      emailService: c.resolve('emailService'),
    });
  }, 'singleton');
  // Phase 4: teams, coaches, co-coaches and transfers.
  container.register('teamAdminService', (c) => {
    const TeamAdminService = require('../services/superadmin/team-admin.service');
    const service = new TeamAdminService({
      correctionService: c.resolve('correctionService'),
      playerTeamAdminService: c.resolve('playerTeamAdminService'),
      competitionRepository: c.resolve('competitionRepository'),
      logger: c.resolve('logger'),
    });
    // Resolved on first use: the finals service reads scores, so not a constructor dependency.
    Object.defineProperty(service, '_qualification', { get: () => c.resolve('qualificationService'), configurable: true });
    c.resolve('correctionService').registerUndo('team', (actor, id, values, reason) => service.undoFields(actor, id, values, reason));
    return service;
  }, 'singleton');
  // Phase 5: the owner corrects a score.
  container.register('scoreCorrectionService', (c) => {
    const ScoreCorrectionService = require('../services/superadmin/score-correction.service');
    const service = new ScoreCorrectionService({
      correctionService: c.resolve('correctionService'),
      calculationService: c.resolve('calculationService'),
      competitionRepository: c.resolve('competitionRepository'),
      logger: c.resolve('logger'),
    });
    Object.defineProperty(service, '_qualification', { get: () => c.resolve('qualificationService'), configurable: true });
    Object.defineProperty(service, '_scoring', { get: () => c.resolve('scoringService'), configurable: true });
    return service;
  }, 'singleton');
  // Phase 6: competition entries and manual payments.
  container.register('entriesAdminService', (c) => {
    const EntriesAdminService = require('../services/superadmin/entries-admin.service');
    return new EntriesAdminService({
      correctionService: c.resolve('correctionService'),
      competitionRepository: c.resolve('competitionRepository'),
      transactionRepository: c.resolve('transactionRepository'),
      logger: c.resolve('logger'),
    });
  }, 'singleton');
  container.register('judgeService', (c) => {
    const JudgeService = require('../services/user/judge.service');
    return new JudgeService({
      judgeRepository: c.resolve('judgeRepository'),
      judgeAccountRepository: c.resolve('judgeAccountRepository'),
      competitionRepository: c.resolve('competitionRepository'),
      teamRepository: c.resolve('teamRepository'),
      playerRepository: c.resolve('playerRepository'),
      scoreRepository: c.resolve('scoreRepository'),
      tokenService: c.resolve('tokenService'),
      socketManager: null,
      logger: c.resolve('logger'),
      cacheService: c.resolve('cacheService'),
      metrics: c.resolve('metrics'),
    });
  }, 'singleton');
  container.register('judgeAccountService', (c) => new JudgeAccountService({
    judgeAccountRepository: c.resolve('judgeAccountRepository'),
    judgeRepository: c.resolve('judgeRepository'),
    competitionRepository: c.resolve('competitionRepository'),
    tokenService: c.resolve('tokenService'),
    logger: c.resolve('logger'),
  }), 'singleton');
  container.register('registrationService', (c) => withPlayerTeams(c, new RegistrationService(
    c.resolve('competitionRepository'),
    c.resolve('teamRepository'),
    c.resolve('cacheService'),
    c.resolve('logger')
  )), 'singleton');
  container.register('teamService', (c) => withPlayerTeams(c, new TeamService(
    c.resolve('teamRepository'),
    c.resolve('playerRepository'),
    c.resolve('competitionRepository'),
    c.resolve('cacheService'),
    null,
    c.resolve('logger')
  )), 'singleton');
  // Depends on adminService for `getSubmittedTeams`, which is the single
  // definition of "which teams are in this category" — the same one the judge
  // dashboard renders. Registered after it, and the dependency is one-way
  // (adminService knows nothing about running order), so the container's
  // circular-dependency detector stays quiet.
  container.register('performanceOrderService', (c) => new PerformanceOrderService({
    performanceOrderRepository: c.resolve('performanceOrderRepository'),
    adminService: c.resolve('adminService'),
    judgeRepository: c.resolve('judgeRepository'),
    // Injected lazily after the HTTP server exists — see servicesNeedingSocket
    // in initializeSocketIO. A service missing from that list loses its
    // broadcasts silently, which here would mean the other judges' tablets
    // never re-sort.
    socketManager: null,
    logger: c.resolve('logger'),
  }), 'singleton');
  // Competition I → II / III, automatically (docs/archive/qualification-plan.md).
  container.register('qualificationService', (c) => new QualificationService({
    qualificationRepository: c.resolve('qualificationRepository'),
    competitionRepository: c.resolve('competitionRepository'),
    scoreRepository: c.resolve('scoreRepository'),
    tieBreakDrawRepository: c.resolve('tieBreakDrawRepository'),
    teamRepository: c.resolve('teamRepository'),
    otpService: c.resolve('otpService'),
    logger: c.resolve('logger'),
  }), 'singleton');
  container.register('scoringService', (c) => withCertificates(c, withQualification(c, new ScoringService(
    c.resolve('scoreRepository'),
    c.resolve('competitionRepository'),
    c.resolve('playerRepository'),
    c.resolve('judgeRepository'),
    null,
    c.resolve('logger'),
    // Task 3.1: the score-aggregation and ranking methods moved here from
    // admin.service need the calculation service.
    c.resolve('calculationService'),
    // `submitScore` validates the team a score is filed against.
    c.resolve('teamRepository'),
    c.resolve('metrics'),
    c.resolve('tieBreakDrawRepository')
  ))), 'singleton');
  // Validates a draw against the standing scoringService ranks; one-way.
  container.register('tieBreakDrawService', (c) => withQualification(c, new TieBreakDrawService({
    tieBreakDrawRepository: c.resolve('tieBreakDrawRepository'),
    scoringService: c.resolve('scoringService'),
    logger: c.resolve('logger'),
  })), 'singleton');

  container.register('competitionController', (c) => createCompetitionController(c), 'singleton');
  container.register('teamController', (c) => createTeamController(c), 'singleton');
  // The detailed health report is for the operator (metrics bearer token);
  // anonymous callers get statuses only (security audit 2026-10-31, M6).
  container.register('healthController', (c) => {
    const { hasMetricsToken } = require('../middleware/metrics-auth.middleware');
    return new HealthController(
      c.resolve('healthMonitor'),
      c.resolve('logger'),
      (req) => hasMetricsToken(req, c.resolve('config').get('observability.metricsTokens'))
    );
  }, 'singleton');
  container.register('coachController', (c) => createCoachController(c), 'singleton');
  container.register('adminController', (c) => createAdminController(c), 'singleton');
  container.register('publicController', (c) => createPublicController(c), 'singleton');
  container.register('statsController', (c) => createStatsController(c), 'singleton');
  container.register('authController', (c) => createAuthController(c), 'singleton');
  container.register('accountRequestController', (c) => createAccountRequestController(c), 'singleton');
  container.register('coachPlayerController', (c) => createCoachPlayerController(c), 'singleton');
  container.register('entriesLotsExportService', (c) => new EntriesLotsExportService({
    performanceOrderService: c.resolve('performanceOrderService'),
    logger: c.resolve('logger'),
  }), 'singleton');
  container.register('playerController', (c) => createPlayerController(c), 'singleton');
  container.register('judgeController', (c) => createJudgeController(c), 'singleton');
  container.register('superAdminController', (c) => createSuperAdminController(c), 'singleton');
  container.register('paymentController', (c) => createPaymentController(c), 'singleton');
  container.register('performanceOrderController', (c) => createPerformanceOrderController(c), 'singleton');
  container.register('tieBreakDrawController', (c) => createTieBreakDrawController(c), 'singleton');
  container.register('qualificationController', (c) => createQualificationController(c), 'singleton');
  container.register('playerTeamAdminService', (c) => new PlayerTeamAdminService({
    playerRepository: c.resolve('playerRepository'),
    teamRepository: c.resolve('teamRepository'),
    competitionRepository: c.resolve('competitionRepository'),
    auditLogRepository: c.resolve('auditLogRepository'),
    playerTeamConflictRepository: c.resolve('playerTeamConflictRepository'),
    logger: c.resolve('logger'),
  }), 'singleton');
  container.register('playerTeamAdminController', (c) => createPlayerTeamAdminController(c), 'singleton');
  container.register('walkInController', (c) => createWalkInController(c), 'singleton');

  container.register('cacheWarmer', (c) => new CacheWarmer(
    c.resolve('competitionService'),
    null,
    c.resolve('teamService'),
    c.resolve('logger')
  ), 'singleton');

  return { container, config: container.resolve('config') };
}

/**
 * Initialize Socket.IO components
 * Must be called after HTTP server is created
 * @param {http.Server} httpServer - HTTP server instance
 * @returns {SocketManager} Socket manager instance
 */
function initializeSocketIO(httpServer) {
  container.register('socketManager', (c) => {
    const manager = new SocketManager(
      httpServer,
      c.resolve('tokenService'),
      c.resolve('authorizationService'),
      c.resolve('config'),
      c.resolve('logger'),
      c.resolve('metrics')
    );

    // Lets the handshake refuse a deactivated or deleted account, as every
    // HTTP request already does (security audit 2026-10-31, L5).
    manager.loadUser = (userType, userId) =>
      c.resolve('authenticationService').getRepositoryByType(userType).findById(userId);
    
    // Initialize the Socket.IO server
    manager.initialize();
    
    return manager;
  }, 'singleton');

  const socketManager = container.resolve('socketManager');

  // Provide lazy socket manager access to services that need it (LOW-14)
  // Instead of mutating `.socketManager` after resolution, we set a lazy getter
  // that resolves from the DI container on first access.
  const servicesNeedingSocket = [
    'scoringService',
    'competitionService',
    'teamService',
    'judgeService',
    'adminService',
    // Broadcasts `performance_order_updated` so a Senior Judge's drag lands on
    // every other tablet in the panel. Omitting it here does not fail loudly:
    // `broadcast()` no-ops on a null socketManager and the save still succeeds,
    // so the only symptom is judges quietly seeing a stale running order.
    'performanceOrderService',
    // A Super Admin score correction refreshes open score screens.
    'scoreCorrectionService',
  ];

  for (const serviceName of servicesNeedingSocket) {
    const service = container.resolve(serviceName);
    Object.defineProperty(service, 'socketManager', {
      get() {
        // Replace the getter with the resolved value after first access
        const sm = container.resolve('socketManager');
        Object.defineProperty(this, 'socketManager', { value: sm, writable: true, configurable: true });
        return sm;
      },
      configurable: true,
    });
  }

  // Register event handlers
  container.register('scoringHandler', (c) => {
    const handler = new ScoringHandler(
      c.resolve('socketManager'),
      c.resolve('scoringService'),
      c.resolve('authorizationService'),
      c.resolve('logger'),
      c.resolve('judgeService'),
      // The competition lock needs the meet's endDate; the socket path is the
      // one live-scoring surface that does not pass through Express, so it
      // cannot borrow `competition-lock.middleware` and reads the record itself.
      c.resolve('competitionRepository')
    );
    
    // Register event handlers
    handler.register();
    
    return handler;
  }, 'singleton');

  container.register('notificationHandler', (c) => {
    const handler = new NotificationHandler(
      c.resolve('socketManager'),
      c.resolve('logger')
    );
    
    // Register event handlers
    handler.register();
    
    return handler;
  }, 'singleton');

  // Resolve handlers to initialize
  container.resolve('scoringHandler');
  container.resolve('notificationHandler');

  return socketManager;
}

/**
 * Warm cache with frequently accessed data
 * Should be called after application initialization
 * @returns {Promise<Object>} Warming statistics
 */
async function warmCache() {
  try {
    const cacheWarmer = container.resolve('cacheWarmer');
    const stats = await cacheWarmer.warmCache();
    return stats;
  } catch (error) {
    const logger = container.resolve('logger');
    logger.error('Cache warming failed during startup', { error: error.message });
    // Don't throw - cache warming failure shouldn't prevent app startup
    return { errors: [{ type: 'startup', error: error.message }] };
  }
}

module.exports = { bootstrap, initializeSocketIO, warmCache };
