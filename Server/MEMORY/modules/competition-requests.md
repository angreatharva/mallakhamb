---
doc: modules/competition-requests
covers:
  - src/models/CompetitionRequest.js
  - src/services/competition/competition-request.service.js
  - src/routes/competition-request.routes.js
read_when: "changing the public Host a competition form, or how a request becomes a competition"
depends_on: [modules/competition, modules/email]
last_verified: 2026-12-29
---

# Competition requests ("Host a competition")

Plan and owner decisions: `docs/competition-requests-plan.md`.

- `POST /api/public/competition-requests` (no sign-in) → `GET /api/superadmin/competition-requests`,
  `POST …/:requestId/approve`, `POST …/:requestId/reject`.
- **Approve is safe to retry**: the competition is created with the request's own
  `_id`, and the status leaves `pending` last. A second try finds the same meet.
- The body is built by `superAdminService.buildCompetitionBody`, shared with
  `createCompetition`, so both accept and refuse the same details.
- Nothing is mailed to the organiser before a decision: the address is unverified.
- Guards: 5 an hour per IP, 3 waiting per email, owner mails stop after 20
  requests in 24 h (requests are still kept), hidden field `website`.
- `COMPETITION_REQUEST_EMAILS` (comma separated) has no default; empty logs a
  warning at start and nobody is mailed.
- Tests: `tests/integration/competition-requests.test.js`; browser:
  `Web/e2e/competition-request.spec.js`.
