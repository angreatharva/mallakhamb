/**
 * Participation certificate routes (docs/participation-certificates-plan.md).
 *
 *   /api/superadmin/certificates/*   templates + every meet   (inside the Super Admin router)
 *   /api/admin/certificates/*        the meets this admin runs (auth + requireAdmin)
 *   /api/public/certificates/*       the public Certificates page (no auth)
 *   /api/coaches/certificates/*      the coach's own team(s) (auth + requireCoach)
 *
 * Scope (which meet an admin may touch, which certificate a coach may
 * download) is decided by CertificateService on every call, not by the route.
 *
 * @module routes/certificates.routes
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const { body, param, query } = require('express-validator');
const { handleValidationErrors } = require('../middleware/validation.middleware');
const { isSuperAdmin } = require('../utils/security/competition-access.util');
const { teamCoachOf } = require('../utils/auth/team-coach.util');
const { contentDisposition } = require('../services/certificates/certificate.service');
const { MAX_BYTES } = require('../services/certificates/certificate-template.service');

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const v = (chain) => [...chain, handleValidationErrors];

const actorOf = (req) => {
  const owner = isSuperAdmin(req.user, req.userType);
  return {
    id: String(req.user._id),
    name: req.user.name || null,
    type: owner ? 'superadmin' : 'admin',
    isSuperAdmin: owner,
    competitions: (req.user.competitions || []).map(String),
  };
};

const FILTERS = [
  query('team').optional({ values: 'falsy' }).isMongoId(),
  query('gender').optional({ values: 'falsy' }).isIn(['Male', 'Female']),
  query('ageGroup').optional({ values: 'falsy' }).isString().isLength({ max: 40 }),
  query('apparatus').optional({ values: 'falsy' }).isString().isLength({ max: 40 }),
  query('q').optional({ values: 'falsy' }).isString().isLength({ max: 60 }),
  query('page').optional({ values: 'falsy' }).isInt({ min: 1, max: 1000 }),
];
const filtersOf = (req) => ({
  team: req.query.team || undefined,
  gender: req.query.gender || undefined,
  ageGroup: req.query.ageGroup || undefined,
  apparatus: req.query.apparatus || undefined,
  q: req.query.q || undefined,
  page: req.query.page || undefined,
});

function sendPdf(res, { bytes, fileName }, inline) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', fileName));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.end(Buffer.from(bytes));
}

const zipName = (base) => `${String(base || 'Certificates').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80)}.zip`;

/**
 * Super Admin + Admin routes.
 * @param {import('express').Router} router
 * @param {Object} container
 * @param {Array<Function>} [guards]
 * @param {{templates?: boolean}} [opts] - templates: mount the template library (Super Admin only)
 */
function mountCertificateAdminRoutes(router, container, guards = [], { templates = false } = {}) {
  const certs = () => container.resolve('certificateService');
  const tpl = () => container.resolve('certificateTemplateService');
  const mail = () => container.resolve('certificateMailService');
  const base = [...guards];

  if (templates) {
    const upload = express.raw({ type: ['application/pdf', 'image/png', 'image/jpeg', 'application/octet-stream'], limit: MAX_BYTES + 1024 });
    router.get('/certificates/catalogue', ...base, (req, res) => res.json({ success: true, data: tpl().catalogue() }));
    router.get('/certificates/templates', ...base, asyncHandler(async (req, res) => {
      res.json({ success: true, data: await tpl().list() });
    }));
    router.post('/certificates/templates', ...base, upload,
      ...v([query('name').optional().isString().isLength({ max: 120 }), query('fileName').optional().isString().isLength({ max: 200 })]),
      asyncHandler(async (req, res) => {
        const data = await tpl().upload(actorOf(req), Buffer.isBuffer(req.body) ? req.body : null, { name: req.query.name, fileName: req.query.fileName });
        res.status(201).json({ success: true, data, message: 'Template uploaded' });
      }));
    router.get('/certificates/templates/:templateId', ...base, ...v([param('templateId').isMongoId()]), asyncHandler(async (req, res) => {
      res.json({ success: true, data: await tpl().get(req.params.templateId) });
    }));
    router.get('/certificates/templates/:templateId/pdf', ...base, ...v([param('templateId').isMongoId()]), asyncHandler(async (req, res) => {
      const t = await tpl().withPdf(req.params.templateId);
      sendPdf(res, { bytes: t.pdf, fileName: `${t.name}.pdf` }, true);
    }));
    router.put('/certificates/templates/:templateId', ...base,
      ...v([param('templateId').isMongoId(), body('name').optional().isString().isLength({ max: 120 }), body('fields').optional().isArray({ max: 30 })]),
      asyncHandler(async (req, res) => {
        res.json({ success: true, data: await tpl().update(actorOf(req), req.params.templateId, { name: req.body.name, fields: req.body.fields }), message: 'Template saved' });
      }));
    router.post('/certificates/templates/:templateId/rename', ...base,
      ...v([param('templateId').isMongoId(), body('name').isString().isLength({ min: 1, max: 120 })]),
      asyncHandler(async (req, res) => {
        res.json({ success: true, data: await tpl().rename(actorOf(req), req.params.templateId, req.body.name) });
      }));
    router.post('/certificates/templates/:templateId/preview', ...base,
      ...v([param('templateId').isMongoId(), body('fields').optional().isArray({ max: 30 }), body('outline').optional().isBoolean(), body('longestName').optional().isString().isLength({ max: 120 })]),
      asyncHandler(async (req, res) => {
        const out = await tpl().preview(req.params.templateId, { fields: req.body.fields, outline: !!req.body.outline, longestName: req.body.longestName || null });
        res.setHeader('X-Certificate-Warnings', encodeURIComponent(JSON.stringify(out.warnings || [])));
        sendPdf(res, { bytes: out.bytes, fileName: 'Sample certificates.pdf' }, true);
      }));
    router.post('/certificates/templates/:templateId/verify', ...base, ...v([param('templateId').isMongoId()]), asyncHandler(async (req, res) => {
      res.json({ success: true, data: await tpl().verify(actorOf(req), req.params.templateId), message: 'Template verified' });
    }));
    router.post('/certificates/templates/:templateId/duplicate', ...base, ...v([param('templateId').isMongoId()]), asyncHandler(async (req, res) => {
      res.status(201).json({ success: true, data: await tpl().duplicate(actorOf(req), req.params.templateId), message: 'Copy made' });
    }));
    router.delete('/certificates/templates/:templateId', ...base, ...v([param('templateId').isMongoId()]), asyncHandler(async (req, res) => {
      res.json({ success: true, data: await tpl().archive(actorOf(req), req.params.templateId), message: 'Template archived' });
    }));
  }

  const meet = [param('competitionId').isMongoId()];

  router.get('/certificates/meets/:competitionId', ...base, ...v(meet), asyncHandler(async (req, res) => {
    res.json({ success: true, data: await certs().getSettings(actorOf(req), req.params.competitionId) });
  }));
  router.put('/certificates/meets/:competitionId', ...base,
    ...v([...meet,
      body('enabled').optional().isBoolean(),
      body('paused').optional().isBoolean(),
      body('templateId').optional({ values: 'null' }).custom((x) => x === '' || x === null || /^[a-f0-9]{24}$/i.test(String(x))),
      body('publicCode').optional().isString().isLength({ min: 3, max: 24 })]),
    asyncHandler(async (req, res) => {
      const data = await certs().saveSettings(actorOf(req), req.params.competitionId, {
        enabled: req.body.enabled, paused: req.body.paused, templateId: req.body.templateId, publicCode: req.body.publicCode,
      });
      res.json({ success: true, data, message: 'Certificate settings saved' });
    }));
  router.post('/certificates/meets/:competitionId/issue-now', ...base, ...v(meet), asyncHandler(async (req, res) => {
    res.json({ success: true, data: await certs().issueNow(actorOf(req), req.params.competitionId) });
  }));
  router.get('/certificates/meets/:competitionId/list', ...base, ...v([...meet, ...FILTERS]), asyncHandler(async (req, res) => {
    res.json({ success: true, data: await certs().board(actorOf(req), req.params.competitionId, filtersOf(req)) });
  }));
  router.get('/certificates/meets/:competitionId/zip', ...base, ...v([...meet, ...FILTERS]), asyncHandler(async (req, res) => {
    const set = await certs().adminZipItems(actorOf(req), req.params.competitionId, filtersOf(req));
    await certs().streamZip(set, res, zipName('Certificates'));
  }));
  router.get('/certificates/meets/:competitionId/qr.png', ...base, ...v(meet), asyncHandler(async (req, res) => {
    const { png, code } = await certs().qrPng(actorOf(req), req.params.competitionId);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `Certificates QR - ${code}.png`));
    res.end(png);
  }));
  router.get('/certificates/meets/:competitionId/poster.pdf', ...base, ...v(meet), asyncHandler(async (req, res) => {
    const { bytes, code } = await certs().posterPdf(actorOf(req), req.params.competitionId);
    sendPdf(res, { bytes, fileName: `Certificates poster - ${code}.pdf` }, true);
  }));
  router.post('/certificates/meets/:competitionId/reset-dry-run', ...base, ...v(meet), asyncHandler(async (req, res) => {
    res.json({ success: true, data: await certs().resetDryRun(actorOf(req), req.params.competitionId) });
  }));
  router.get('/certificates/issues/:issueId/pdf', ...base, ...v([param('issueId').isMongoId(), query('dl').optional().isIn(['0', '1'])]), asyncHandler(async (req, res) => {
    const issue = await certs().adminIssue(actorOf(req), req.params.issueId);
    sendPdf(res, await certs().pdfFor(issue, { count: false }), req.query.dl !== '1');
  }));
  router.post('/certificates/issues/:issueId/revoke', ...base,
    ...v([param('issueId').isMongoId(), body('reason').optional().isString().isLength({ max: 200 }), body('restore').optional().isBoolean()]),
    asyncHandler(async (req, res) => {
      res.json({ success: true, data: await certs().revoke(actorOf(req), req.params.issueId, { reason: req.body.reason, restore: !!req.body.restore }) });
    }));
  router.put('/certificates/issues/:issueId', ...base,
    ...v([param('issueId').isMongoId(),
      body('fullName').optional().isString().isLength({ min: 1, max: 120 }),
      body('teamName').optional().isString().isLength({ min: 1, max: 120 }),
      body('gender').optional().isIn(['Male', 'Female']),
      body('apparatus').optional().isArray({ min: 1, max: 3 }),
      body('reason').isString().isLength({ min: 1, max: 200 })]),
    asyncHandler(async (req, res) => {
      res.json({ success: true, data: await certs().correct(actorOf(req), req.params.issueId, req.body), message: 'Certificate corrected' });
    }));

  // ---- Email coaches desk
  router.get('/certificates/meets/:competitionId/email', ...base, ...v(meet), asyncHandler(async (req, res) => {
    res.json({ success: true, data: await mail().status(actorOf(req), req.params.competitionId) });
  }));
  router.post('/certificates/meets/:competitionId/email/send', ...base,
    ...v([...meet, body('coachIds').isArray({ min: 1, max: 1000 }), body('coachIds.*').isMongoId(),
      body('sendNow').optional({ values: 'null' }).isInt({ min: 0, max: 5000 }), body('autoContinue').optional().isBoolean()]),
    asyncHandler(async (req, res) => {
      const data = await mail().send(actorOf(req), req.params.competitionId, {
        coachIds: req.body.coachIds, sendNow: req.body.sendNow, autoContinue: !!req.body.autoContinue,
      });
      res.json({ success: true, data });
    }));
  router.post('/certificates/meets/:competitionId/email/continue', ...base,
    ...v([...meet, body('sendNow').optional({ values: 'null' }).isInt({ min: 0, max: 5000 })]),
    asyncHandler(async (req, res) => {
      res.json({ success: true, data: await mail().continue(actorOf(req), req.params.competitionId, { sendNow: req.body.sendNow }) });
    }));
  router.post('/certificates/meets/:competitionId/email/cancel', ...base,
    ...v([...meet, body('coachIds').optional().isArray({ max: 1000 })]),
    asyncHandler(async (req, res) => {
      res.json({ success: true, data: await mail().cancelQueued(actorOf(req), req.params.competitionId, { coachIds: req.body.coachIds }) });
    }));
  router.post('/certificates/meets/:competitionId/email/retry', ...base, ...v(meet), asyncHandler(async (req, res) => {
    res.json({ success: true, data: await mail().retryFailed(actorOf(req), req.params.competitionId) });
  }));

  return router;
}

/** The public Certificates page's API. */
function createPublicCertificateRoutes(container) {
  const router = express.Router();
  const certs = () => container.resolve('certificateService');
  const config = container.resolve('config');
  const skip = () => config.get('server.nodeEnv') === 'test';
  const limiter = (max, windowMs = 60 * 1000) => rateLimit({
    windowMs, max, skip, standardHeaders: true, legacyHeaders: false,
    message: { success: false, error: { message: 'Too many requests. Please wait a minute and try again.', code: 'RATE_LIMIT_EXCEEDED' } },
  });
  const noindex = (req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex'); next(); };

  router.get('/competitions', noindex, limiter(120), asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({ success: true, data: await certs().publicMeets() });
  }));
  router.get('/list', noindex, limiter(120), ...v([query('c').isString().isLength({ min: 3, max: 24 }), ...FILTERS]), asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.json({ success: true, data: await certs().publicList(req.query.c, filtersOf(req)) });
  }));
  router.get('/zip', noindex, limiter(6), ...v([query('c').isString().isLength({ min: 3, max: 24 }), ...FILTERS]), asyncHandler(async (req, res) => {
    const set = await certs().publicZipItems(req.query.c, filtersOf(req));
    await certs().streamZip(set, res, zipName(`Certificates - ${req.query.c}`));
  }));
  router.get('/:issueId/pdf', noindex, limiter(60), ...v([param('issueId').isMongoId(), query('dl').optional().isIn(['0', '1'])]), asyncHandler(async (req, res) => {
    const issue = await certs().publicIssue(req.params.issueId);
    sendPdf(res, await certs().pdfFor(issue), req.query.dl !== '1');
  }));
  return router;
}

/** The coach dashboard's Certificates tab. */
function mountCoachCertificateRoutes(router, container, guards = []) {
  const certs = () => container.resolve('certificateService');
  router.get('/certificates/competitions', ...guards, asyncHandler(async (req, res) => {
    res.json({ success: true, data: await certs().coachMeets(teamCoachOf(req)) });
  }));
  router.get('/certificates', ...guards, ...v([query('competition').isMongoId(), ...FILTERS]), asyncHandler(async (req, res) => {
    res.json({ success: true, data: await certs().coachList(teamCoachOf(req), req.query.competition, filtersOf(req)) });
  }));
  router.get('/certificates/zip', ...guards, ...v([query('competition').isMongoId(), ...FILTERS]), asyncHandler(async (req, res) => {
    const set = await certs().coachZipItems(teamCoachOf(req), req.query.competition, filtersOf(req));
    await certs().streamZip(set, res, zipName('Certificates'));
  }));
  router.get('/certificates/:issueId/pdf', ...guards, ...v([param('issueId').isMongoId(), query('dl').optional().isIn(['0', '1'])]), asyncHandler(async (req, res) => {
    const issue = await certs().coachIssue(teamCoachOf(req), req.params.issueId);
    sendPdf(res, await certs().pdfFor(issue), req.query.dl !== '1');
  }));
  return router;
}

module.exports = {
  mountCertificateAdminRoutes,
  createPublicCertificateRoutes,
  mountCoachCertificateRoutes,
  actorOf,
};
