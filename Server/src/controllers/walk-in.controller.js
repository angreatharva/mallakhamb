/**
 * Walk-in desk controller. See services/walk-in/walk-in.service.
 *
 * @module controllers/walk-in.controller
 */

const { asyncHandler } = require('../middleware/error.middleware');
const { teamCoachOf } = require('../utils/auth/team-coach.util');

/** Who is at the desk — passed to every service call. */
const actorOf = (req) => ({ id: req.userType === 'coach' ? teamCoachOf(req) : req.user._id, userType: req.userType, user: req.user });

function createWalkInController(container) {
  const service = () => container.resolve('walkInService');
  const ok = (res, data, message, status = 200) => res.status(status).json({ success: true, data, ...(message ? { message } : {}) });

  return {
    listMeets: asyncHandler(async (req, res) => ok(res, await service().listOpenMeets(actorOf(req)))),

    ocrStatus: asyncHandler(async (req, res) => ok(res, await service().ocrStatus())),

    findCoach: asyncHandler(async (req, res) => {
      // ?q= searches name / email / phone / team; ?email= is the exact lookup.
      if (req.query.q !== undefined) return ok(res, { coaches: await service().searchCoaches(req.query.q) });
      return ok(res, { coach: await service().findCoach(req.query.email) });
    }),

    createCoach: asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      ok(res, await service().createCoach(actorOf(req), req.body), 'Coach account created', 201);
    }),

    setDefaultPassword: asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      ok(res, await service().setCoachDefaultPassword(actorOf(req), req.params.coachId, req.body), 'Default player password saved');
    }),

    ensureTeam: asyncHandler(async (req, res) => {
      const data = await service().ensureTeam(actorOf(req), req.params.coachId, req.body);
      ok(res, data, data.created ? 'Team created' : 'The coach already has a team', data.created ? 201 : 200);
    }),

    getDefaultPassword: asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      ok(res, await service().coachDefaultPassword(actorOf(req), req.params.coachId));
    }),

    teamStatus: asyncHandler(async (req, res) => ok(res, await service().teamStatus(actorOf(req), req.query))),

    unlockTeam: asyncHandler(async (req, res) => ok(res, await service().unlockTeam(actorOf(req), req.body), 'Team unlocked')),

    excelTemplate: asyncHandler(async (req, res) => {
      const file = await service().excelTemplate();
      res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.set('Content-Disposition', 'attachment; filename="mallakhamb-walk-in-template.xlsx"');
      res.send(file);
    }),

    parseExcel: asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      ok(res, await service().parseExcel(actorOf(req), req.body));
    }),

    importExcel: asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      ok(res, await service().importExcel(actorOf(req), req.params.draftId, req.body, { fileName: typeof req.query.fileName === 'string' ? req.query.fileName : undefined }));
    }),

    previewExcel: asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      ok(res, await service().previewExcel(actorOf(req), req.query.competitionId, req.body, req.query.choices));
    }),

    startExcel: asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      ok(res, await service().startExcel(actorOf(req), req.query.competitionId, req.body, {
        choices: req.query.choices, expect: req.query.expect, team: req.query.team, fileName: req.query.fileName,
      }));
    }),

    excelReport: asyncHandler(async (req, res) => {
      const file = await service().excelReport(actorOf(req), req.query.competitionId, req.body, req.query.choices);
      res.set('Cache-Control', 'no-store');
      res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.set('Content-Disposition', 'attachment; filename="mallakhamb-import-report.xlsx"');
      res.send(file);
    }),

    formPdf: asyncHandler(async (req, res) => {
      const { pdf } = await service().formPdf();
      res.set('Content-Type', 'application/pdf');
      res.set('Content-Disposition', 'attachment; filename="mallakhamb-walk-in-form.pdf"');
      res.send(pdf);
    }),

    // The coach's own form for the competition in their session (paper form).
    coachCurrentDraft: asyncHandler(async (req, res) => ok(res, await service().coachPaperForm(actorOf(req), req.competitionId))),

    coachOpenDraft: asyncHandler(async (req, res) => ok(res, await service().openDraft(actorOf(req), { competitionId: req.competitionId, coachId: teamCoachOf(req) }), undefined, 201)),

    listDrafts: asyncHandler(async (req, res) => ok(res, await service().listDrafts(actorOf(req), req.query.competitionId))),

    openDraft: asyncHandler(async (req, res) => ok(res, await service().openDraft(actorOf(req), req.body), undefined, 201)),

    getDraft: asyncHandler(async (req, res) => ok(res, await service().view(actorOf(req), req.params.draftId))),

    cancelDraft: asyncHandler(async (req, res) => ok(res, await service().cancelDraft(actorOf(req), req.params.draftId), 'Form discarded')),

    scan: asyncHandler(async (req, res) => {
      // Crops are photos of a child's handwriting: never cached anywhere.
      res.set('Cache-Control', 'no-store');
      ok(res, await service().scanPage(actorOf(req), req.params.draftId, req.body, { pageHint: req.query.page }));
    }),

    saveRows: asyncHandler(async (req, res) => ok(res, await service().saveRows(actorOf(req), req.params.draftId, req.body))),

    submit: asyncHandler(async (req, res) => ok(res, await service().submit(actorOf(req), req.params.draftId), 'Players registered and entered')),

    createPaymentOrder: asyncHandler(async (req, res) => ok(res, await service().createPaymentOrder(actorOf(req), req.params.draftId))),

    verifyPayment: asyncHandler(async (req, res) => ok(res, await service().verifyPayment(actorOf(req), req.params.draftId, req.body), 'Payment received')),

    quoteDiscount: asyncHandler(async (req, res) => ok(res, await service().quoteDiscount(actorOf(req), req.params.draftId, req.body.discountCode))),

    resubmitPaid: asyncHandler(async (req, res) => ok(res, await service().resubmitPaid(actorOf(req), req.params.draftId), 'Entry submitted — nothing new to pay')),
    redeemDiscount: asyncHandler(async (req, res) => ok(res, await service().redeemDiscount(actorOf(req), req.params.draftId, req.body.discountCode), 'Entry submitted')),

    slip: asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      ok(res, await service().slip(actorOf(req), req.params.draftId));
    }),
  };
}

module.exports = createWalkInController;
