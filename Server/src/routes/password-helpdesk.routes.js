/**
 * Password Help Desk routes (docs/participation-certificates-plan.md, Part B),
 * mounted twice with the same handlers:
 *
 *   /api/superadmin/helpdesk/*  inside the Super Admin router (auth + requireSuperAdmin)
 *   /api/admin/helpdesk/*       behind auth + requireAdmin
 *
 * WHO may act on WHICH account is decided by PasswordHelpdeskService for every
 * call (an Admin only reaches accounts in the meets they run, never an admin),
 * not by the route or by which buttons the client draws.
 *
 * PASSWORD_HELPDESK_ENABLED=false makes every route answer 404.
 *
 * @module routes/password-helpdesk.routes
 */

const rateLimit = require('express-rate-limit');
const { handleValidationErrors } = require('../middleware/validation.middleware');
const { isSuperAdmin } = require('../utils/security/competition-access.util');
const validators = require('../validators/helpdesk.validator');

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** What the service and History need to know about the person at the desk. */
const actorOf = (req) => {
  const owner = isSuperAdmin(req.user, req.userType);
  return {
    id: String(req.user._id),
    name: req.user.name || null,
    type: owner ? 'superadmin' : 'admin',
    isSuperAdmin: owner,
  };
};

/**
 * @param {import('express').Router} router
 * @param {Object} container
 * @param {Array<Function>} [guards] - auth + role middleware, when the router
 *   does not already apply them
 */
function mountHelpdeskRoutes(router, container, guards = [], { owner = false } = {}) {
  const service = () => container.resolve('passwordHelpdeskService');
  const config = container.resolve('config');

  const enabled = (req, res, next) => {
    if (config.get('features.passwordHelpdesk') !== false) return next();
    return res.status(404).json({ success: false, error: { message: 'The Password Help Desk is switched off', code: 'NOT_FOUND' } });
  };

  /*
   * Writes (new code, temporary password, email change): 30 an hour per admin.
   * Showing codes has its own cap of 30 new codes an hour, counted in the
   * database by the service, so it holds across restarts and both VMs.
   */
  const writeLimit = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 30,
    keyGenerator: (req) => `helpdesk:${req.user?._id || 'anon'}`,
    skip: () => config.get('server.nodeEnv') === 'test',
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: { message: 'Too many Help Desk changes this hour. Please wait and try again.', code: 'RATE_LIMIT_EXCEEDED' } },
  });

  const base = [...guards, enabled];
  const v = (chain) => [...chain, handleValidationErrors];

  router.get('/helpdesk/requests', ...base, asyncHandler(async (req, res) => {
    res.json({ success: true, data: await service().list(actorOf(req)) });
  }));

  router.get('/helpdesk/accounts', ...base, ...v(validators.search()), asyncHandler(async (req, res) => {
    res.json({ success: true, data: await service().search(actorOf(req), { q: req.query.q, type: req.query.type || undefined }) });
  }));

  router.post('/helpdesk/accounts/:type/:accountId/code', ...base, writeLimit, ...v(validators.issueCode()), asyncHandler(async (req, res) => {
    const data = await service().issueCode(actorOf(req), req.params.type, req.params.accountId);
    res.json({ success: true, data, message: 'New code made. It was not emailed.' });
  }));

  router.post('/helpdesk/accounts/:type/:accountId/temporary-password', ...base, writeLimit, ...v(validators.temporaryPassword()), asyncHandler(async (req, res) => {
    const data = await service().temporaryPassword(actorOf(req), req.params.type, req.params.accountId, { reason: req.body.reason });
    res.json({ success: true, data, message: 'Temporary password set.' });
  }));

  router.post('/helpdesk/accounts/:type/:accountId/email', ...base, writeLimit, ...v(validators.changeEmail()), asyncHandler(async (req, res) => {
    const data = await service().changeEmail(actorOf(req), req.params.type, req.params.accountId, {
      email: req.body.email, emailType: req.body.emailType || undefined, reason: req.body.reason,
    });
    res.json({ success: true, data, message: 'Email changed. They were signed out everywhere.' });
  }));

  // The email limit and reserve: the Super Admin's router only.
  if (owner) {
    router.put('/helpdesk/email-settings', ...base, writeLimit, ...v(validators.emailSettings()), asyncHandler(async (req, res) => {
      const data = await service().updateEmailSettings(actorOf(req), {
        dailyLimit: req.body.dailyLimit, reserve: req.body.reserve, reason: req.body.reason,
      });
      res.json({ success: true, data, message: 'Email limit saved.' });
    }));
  }

  return router;
}

module.exports = mountHelpdeskRoutes;
module.exports.actorOf = actorOf;
