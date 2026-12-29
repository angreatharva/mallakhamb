/**
 * Competition requests: the public form, and the Super Admin's decisions
 * (docs/competition-requests-plan.md).
 *
 * @module routes/competition-request.routes
 */

const rateLimit = require('express-rate-limit');
const { body, param } = require('express-validator');
const { asyncHandler } = require('../middleware/error.middleware');
const { handleValidationErrors } = require('../middleware/validation.middleware');

/** On the /api/public router. */
function mountPublicCompetitionRequests(router, container) {
  // Always on, unlike the login limiters: this form is anonymous, and every request sends mail.
  // The skip is for the suite, which sends more than an organiser would.
  const limiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    skip: () => container.resolve('config').get('server.nodeEnv') === 'test',
    // A refused form (a wrong date, a name already used) is not a request sent.
    skipFailedRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: { message: 'Too many requests from this connection. Please try again in an hour.', code: 'RATE_LIMIT_EXCEEDED' } },
  });

  router.post('/competition-requests', limiter, asyncHandler(async (req, res) => {
    // `website` is a hidden field no person fills. A bot is told it worked.
    if (!req.body?.website) await container.resolve('competitionRequestService').submit(req.body);
    res.status(201).json({ success: true, message: 'Request sent.' });
  }));
}

/** On the /api/superadmin router, already behind auth + requireSuperAdmin. */
function mountCompetitionRequestDecisions(router, container) {
  const service = () => container.resolve('competitionRequestService');
  const id = param('requestId').isMongoId().withMessage('Invalid request id');

  router.get('/competition-requests', asyncHandler(async (req, res) => {
    res.json({ success: true, data: await service().list() });
  }));
  router.post('/competition-requests/:requestId/approve',
    id,
    body('giveRequesterAccess').optional().isBoolean({ strict: true }),
    body('adminIds').optional().isArray({ max: 100 }),
    body('adminIds.*').isMongoId().withMessage('Each admin id must be valid'),
    handleValidationErrors,
    asyncHandler(async (req, res) => {
      const { giveRequesterAccess, adminIds } = req.body;
      const data = await service().approve(req.params.requestId, { giveRequesterAccess, adminIds }, req.user._id);
      res.json({ success: true, data, message: 'Approved. The competition has been created.' });
    }));
  router.post('/competition-requests/:requestId/reject', id, handleValidationErrors, asyncHandler(async (req, res) => {
    const data = await service().reject(req.params.requestId, req.body.reason, req.user._id);
    res.json({ success: true, data, message: 'Request rejected.' });
  }));
}

module.exports = { mountPublicCompetitionRequests, mountCompetitionRequestDecisions };
