---
doc: modules/walk-in-desk
covers:
  - src/services/walk-in/**
  - src/utils/walk-in/**
  - src/routes/walk-in.routes.js
  - src/controllers/walk-in.controller.js
  - src/validators/walk-in.validator.js
  - src/models/WalkInRegistration.js
  - src/repositories/walk-in-registration.repository.js
  - ../ocr/**
read_when: "touching the walk-in desk (/api/desk), the printed form, the OCR sidecar, or the COP age rule"
depends_on: [03-DOMAIN-MODEL, 09-PAYMENTS, modules/user-services]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

Competition-day registration: an Admin or Super Admin turns a coach's filled
paper form into a coach, a team, no-email players entered in a meet, and a
payment. Web: `Web/src/pages/desk/*` (dashboard tab "Walk-in").

## Flow (`/api/desk`, `requireAdmin`; admin scope + end-date lock in the SERVICE)

0. `GET /form` — the blank PDF (same for every meet).
1. `GET /meets` — meets whose fee window `canPay` now (`resolveFeeWindow`), admins only their own.
2. Coach: `GET /coaches?q=` (`searchCoaches`: any part of name, phone, email or team name, regex-escaped, ≤10 cards with team/email/phone; `3e8e269`) or `?email=` (exact `findCoach`), `POST /coaches` (coach types password + default player password; via `authenticationService.register`), `PUT /coaches/:id/player-default-password` (no current-password check — the coach is at the desk).
3. `POST /coaches/:id/team` → `coachService.createTeam` unless one exists.
4. `POST /drafts` → `coachService.registerTeamForCompetition` + a `WalkInRegistration` draft (or the coach's open one). Refuses a registration already submitted.
5. `POST /drafts/:id/scan` — raw image body (`express.raw`, 8 MB) → `OcrClient.readPage` → rows. The QR must name this meet. A re-scan replaces that page's rows (unless a player exists).
6. `PUT /drafts/:id/rows`, `GET /drafts/:id` — `_check()` is the ONE place every row rule lives: names `^[A-Z][A-Z' -]*[A-Z]$` (Player ID needs a–z), DOB, age on 31 Dec, eligible groups, apparatus offered for the gender, squad cap, duplicates on the form / on the team (reused) / elsewhere (needs `confirmDuplicate`), guardian consent.
7. `POST /drafts/:id/submit` — **resumable**: per row, create via `coachPlayerService.registerPlayer` → write `rows.$.player`; enter via `coachService.addPlayerToAgeGroup` → write `rows.$.entered`. A submit lock (`submitLockedAt`, stale after 2 min) stops double clicks. No Mongo transactions (BaseRepository ignores sessions).
8. Payment: `coachService.createTeamPaymentOrder / verifyTeamPaymentAndSubmit / redeemDiscountAndSubmit(..., { recordedBy })` — `source: 'coach'`, `Transaction.recordedBy` = the admin. Verify now tolerates the webhook having recorded the payment first (11000 → adds `recordedBy`).
9. `GET /drafts/:id/slip` — Player IDs. No passwords (the coach chose the default).

## One child, one Player ID — `utils/walk-in/player-match.util.js`

Every new row is compared with everyone on the coach's team's roster (old `team` or any `levelTeams` entry) plus anyone with the same DOB or the same name: **exact** (same name + DOB) or **close** (same DOB and name within 2 letters / first-last swapped, or same name and DOB one digit off / DD-MM swapped — what a misread photo produces).

**A team is final per level (2026-10-28, docs/archive/team-per-level-plan.md).** Each match carries `heldAt` (the child's team at THIS meet's level) and `heldElsewhere`. `_resolveMatch`: the admin's `matchChoice` ('existing' + `matchPlayer`, or 'new') wins; otherwise ONE exact match on this team or on no team, not held elsewhere, is linked automatically; anything else blocks the row until the admin chooses. A match another team holds at this level can NOT be used (row error; the UI radio is disabled) — only "a different child" (new Player ID, audited `WALK_IN_DIFFERENT_CHILD`). Linking never moves anyone: submit calls `playerTeamService.ensureForEntry({ claim: true })`, which sets this team at this level only (audited `PLAYER_TEAM_SET`, emails the player/guardian and the coaches who hold the child at other levels). Refused if the player is already entered in this meet. `confirmDuplicate` is the legacy form of matchChoice 'new'.

## Age rule (COP 1.8.3.2–1.8.3.5) — `config/cop-rules.js`

`ageCutoffYear(meet)` = the year of the meet's start date, ALWAYS (owner, 2026-10-29; the Super Admin override and the `Competition.ageCutoffYear` field are gone, migration 015 unset saved values). Age = cutoff − birth year. "Under N" includes N; Above16 ≥ 17, Above18 ≥ 19. `eligibleAgeGroups` = lowest + every higher group the meet runs. Mirrored in `Web/src/utils/competition/ageEligibility.js`; **`ageEligibilitySync.test.js` fails on drift**. Since 2026-10-29 enforced EVERYWHERE a player is put into an age group (`utils/data/age-eligibility.util.js`: coach squad entry, the competition route, Super Admin Add Player and its paid order, the player's own choice). Playing up stays allowed; coming back down is allowed for now (parked).

## Form geometry — `utils/walk-in/form-layout.util.js`

**One form for every competition** (MKWI2, `GET /api/desk/form`): the meet is chosen at the desk, so nothing on paper names it. 10 fixed sections (Boys U10/U12/U14/U18/Above18, Girls U10/U12/U14/U16/Above16) × 6 rows (COP 1.9), 3 per page = 4 pages; Hanging only on boys' sections. Whatever a meet does not run (age group, apparatus, a 4-player squad cap) is an error on the review row, never silently dropped. Names: one box each, CAPITALS (per-letter boxes don't fit at writable size); date: **one box per digit** (`cells`), each read alone by the sidecar so box lines never read as "1". `form-pdf.service` draws it (pdfkit + qrcode); the API sends the same page layouts with every photo. QR = `MKWI2|page|pages`; an MKWI1 (old per-meet) QR is refused with "older version — print the current form". Change geometry → bump `FORM_VERSION`.

## OCR sidecar — `ocr/` (Python, see ocr/README.md)

PP-OCRv5 mobile English rec on ONNX Runtime, no detection model; CTC decode masked to the field's alphabet. Corner markers → perspective warp at 10 px/mm; QR → page; tick boxes by ink ratio; row JPEG strips returned for review and never stored. `OCR_URL` unset = desk is manual entry only. `OcrClient` allows 1 in flight + 3 waiting per API process, then 503 `OCR_BUSY`. Self-test: `node scripts/walkInFormFixture.js <dir>` then `python -m mkwi_ocr.selftest --layout <dir>/layout.json [--url …]`. OCI: `deploy/oci/PLAN.md` O15.

## Gotchas

- The Coach model's email regex refuses some valid TLDs (`.test`) — use `example.com` in tests.
- Stored names are HTML-escaped by the registration validators (`'` → `&#x27;`); the desk escapes the same way so duplicate checks match.

## In the e2e chain (2026-10-24)

`scripts/seedWalkIn.js` is the `walkin` step of `setup:api` / `setup` (before panels): the eleven photos (five coaches, five meets) in `tests/fixtures/walk-in/` (rendered from the real form by `npm run walkin:fixtures`, data in `forms.json`) go through `/desk` end to end; every field must read back exactly, the review picks the written group or the COP-rule minimum, then submit, discount payment and the slip's Player IDs are asserted. No reachable sidecar (`GET /desk/ocr/status`) → one SKIPPED line, exit 78, `[skipped]` in the chain. verifySeed's walk-in checks run only when a desk form exists.

## A coach's own paper form (2026-10-29)

`/api/coaches/paper-form/*` (coach.routes: coachAuth + validateCompetitionContext, writes behind the lock guard, scan rate-limited) reuses `walkInController`/`WalkInService` with a coach actor (`_isCoach`): the meet comes from the session (no admin scope, no fee-window check — the coach pays from the dashboard), a coach only ever sees their own drafts (others 404), `currentDraft` never opens one, matches are filtered to the coach's own roster plus EXACT matches, and an exact match another team holds at this level is a row error even as "a different child". Payment methods refuse a coach. One draft per coach+meet is shared with the desk. A `submitted` draft whose registration is paid (Pay Fees) is closed to `paid` on the next view/list. Web: `pages/coach/CoachPaperForm.jsx` (+ `services/user/paper-form.api.js`, same method names as deskAPI); DeskFormStep/DeskSlip take `api` and `who`.

## Since the last pass (2026-11-11, against `f5465b4`)

- The competition and team pickers are searchable (`SearchSelect`) on the web
  side. The OCR sidecar has a pixel cap (audit). No change to the desk flow.

## Desk v2: unlock, Excel, Register player (2026-11-21, branch feature/walk-in-desk-v2)

Plan: `docs/walk-in-desk-v2-plan.md`. GIF: `docs/roles/media/walk-in-desk-unlock-scan-excel-register.gif`.

- **Steps:** Competition → Coach & team → Team status → Players → Payment → Slip. `openDraft` answers a submitted team with 409 `details.reason: 'TEAM_SUBMITTED'`; the web shows `DeskTeamStatusStep` instead of an error.
- **Unlock** — `GET /desk/teams/status`, `POST /desk/teams/unlock {competitionId, coachId, reason}`. **Admins may unlock too** (owner, 2026-11-21) on their assigned meets (`_meetFor`); fee window must be open. One rule for Fix and the desk: `services/registration/team-reopen.service.js` (`reopenFields` stamps `paidEntries` when paid; `reopenTeam` writes History `ENTRY_REOPENED` with `via`). `correctionService.record` now writes `adminType: 'admin'` when `actor.type === 'admin'`. Unlock also closes the team's `submitted` drafts to `paid`, so the next `openDraft` starts a fresh form.
- **Pricing** is unchanged code: `calculateTeamPaymentAmount` skips `paidEntries`; the late fee is per player, so only new players pay it. `view().registration.fees` = `{newPlayers, paidPlayers, entryFees, lateFeePerPlayer, lateFeeTotal, total}`; `view().squad` = players entered before this form (read-only, paid flag).
- **Excel** — `utils/walk-in/excel-layout.util.js` is the ONE column list (template + reader); version cell `Z1 = MKXL1` on both sheets. `services/walk-in/excel.service.js` (exceljs, NOT the npm `xlsx`): `.xlsx` only (zip magic), ≤1 MB, ≤200 rows, values only (formula results), date cells or DD-MM-YYYY text. `GET /desk/excel-template`, `POST /desk/excel/parse` (saves nothing; returns `existingCoach` by email), `POST /desk/drafts/:id/excel?fileName=` (raw body; rows `source: 'excel'`, `excelRow`; empty age group → the COP minimum; same name+DOB already on the form is skipped; `draft.imports[]`). Passwords are never in the file.
- **Register player** tab = the existing typed row; `GET /desk/coaches/:coachId/player-default-password` lets the coach read their default at the desk (audited).
- A scanned tick for an apparatus the meet does not run is now shown as "X (not offered)" so it can be unticked (before: the row could not be fixed).
- Local check: launch `api-desk-v2-check` (+ `web-local-api` on 5177), DB `mallakhamb_desk_v2`, sign-in in `Server/desk-v2-check.local`.

## Bulk Excel import, many teams per sheet (2026-12-16)
- Plan + owner decisions: `docs/walk-in-excel-bulk-import/PLAN.md`. Template is now **MKXL2**: one flat "Players" sheet, one row per player, team/coach columns filled down; Coach Password, Player Password, Coach Phone, Gender, Apparatus required. MKXL1 (old per-team template) still parses for the per-draft Excel tab.
- `POST /api/desk/excel/preview` writes NOTHING; `/excel/start` re-parses, compares the preview fingerprint (`expect`) → 409 `PREVIEW_CHANGED`, then per team: create/reuse coach, ensureTeam, openDraft, append importable rows. `/excel/report` = xlsx of the preview, no passwords. File goes as the raw body; admin answers in the `choices` query JSON (1 MB json limit).
- Re-uploading the same sheet is never an error: rows already in the entry show "Already mapped" and are skipped. Only a critical mismatch (gender, same child twice, team-level problem) stops a row or team; other teams still import.
- An existing coach's sheet passwords are ignored (only filled if missing). Excel-created players get ONE summary mail per coach (`otpService.notifyCoachOfPlayerIds`) after submit, not one per player (`registerPlayer(..., {notify:false})`).
- No index or migration was added on purpose (standby-first OCI deploy refuses those).

## Since the last pass (2026-12-22, against `decb4c0`)

- **Excel "Under 16"** (`9cc4962`): a COP label wins only when that COP group is offered for the row's gender; otherwise a custom group with the same label is used.
- **₹0 meets** (`215c8a0`): Razorpay refuses a ₹0 order, so `resubmitPaidTeam` also takes a never-paid team whose total is ₹0 inside the registration window; Coach Payment and the desk pay step (v1 + v2) route to it.
