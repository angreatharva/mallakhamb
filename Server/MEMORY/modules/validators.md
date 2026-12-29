---
doc: modules/validators
covers:
  - src/validators/**
read_when: "adding or auditing input validation for a route"
depends_on: [02-CONVENTIONS, 05-API-SURFACE]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

## Purpose

`express-validator` chains, one file per domain, composed with
`handleValidationErrors` (see [02-CONVENTIONS.md](../02-CONVENTIONS.md)) as
the last element of a route's middleware array.

## Files

| File | Covers | Notes |
|---|---|---|
| `common.validator.js` | Shared building blocks: `objectId`/`mongoId`, `email`, `accountIdentifier` (email **or Player ID**, read from `identifier` falling back to `email`, normalised into `req.body.identifier`), `password`, `phone`, `pagination`, `dateRange`, `date`, `enumValue`, `string`, `number`, `boolean`, `array` | `password()` enforces ≥8 chars **plus** upper+lower+digit; `phone()` is deliberately locale-agnostic (10-15 digits after stripping punctuation) |
| `auth.validator.js` | forgot-password/verify-otp/reset-password chains — each uses `accountIdentifier()` since 2026-10 | Its header comment notes `login`/register validators were deleted — they had no caller, since each role validates its own login inline or via its own validator file. Each chain takes an optional `userType` (`player`/`coach`/`admin`/`judge`) so a reset is restricted to one account type |
| `account.validator.js` | 2026-10: `/auth/me` (`updateMe`, `changePassword`, `requestEmailChange`, `confirmEmailChange`), `decideRequest` (requestId param), `completeCoachReset` (Player ID + 6-digit code + password) | Every profile field optional; which ones a role may change is `AccountService.EDITABLE_FIELDS`'s call |
| `walk-in.validator.js` | 2026-10: the `/api/desk` chains — see [modules/walk-in-desk.md](walk-in-desk.md). `findCoach` takes `?q=` (≥2 chars) or, without it, `?email=` |
| `player.validator.js` | `createPlayer` (now with `emailType` self/guardian/none, guardian fields required unless `self`, `guardianConsent` required under 18 — `CONSENT_AGE`), `coachRegisterPlayer` (2026-10), `joinTeam` (all used); also exports `updatePlayer`/`getPlayerById`/`deletePlayer`/`assignTeam`, none of which have a matching route — likely orphaned |
| `admin.validator.js` | The full admin write surface — see [05-API-SURFACE.md](../05-API-SURFACE.md) admin table. Judge seats read `JUDGE_SEAT_TYPES` / `MAX_SEAT_NO` from `config/judge-seats.js` (judgeNo 1–7, `judges[]` up to 7 incl. Time Keeper) instead of spelling the list out |
| `competition.validator.js` | Competition CRUD + registration; `level` reads `COMPETITION_LEVELS` (`config/competition-levels.js`); optional `maxTeamSize` (4 or 6) and `apparatusByGender`. A `startAgeGroup` export is imported by `competition.routes.js` but never used (dead import) |
| `team.validator.js` | Team CRUD (note: `team.routes.js` uses its own local inline `validate` helper, not `handleValidationErrors`, for the same effect) |
| `judge.validator.js` | Judge auth + profile + running-order chains — see [07-SCORING-ENGINE.md](../07-SCORING-ENGINE.md) |
| `performance-order.validator.js` | `category()` accepts **both** slug and display `competitionType` forms; `objectIdArray()` caps array size (1-500) as a DoS guard ahead of the service's own membership check |
| `public.validator.js` | `getPublicTeams` (optional competitionId), `getPublicScores` (required competitionId — see [09](../09-PAYMENTS.md)-adjacent history in [modules/public.md](public.md)) |
| `tie-break-draw.validator.js` | `recordDraw` (standing = gender/ageGroup/competitionType/apparatus, `order[]` 2–100 ObjectIds, optional `notes` ≤500) and `clearDraw` (standing + `groupKey` of 2–100 comma-joined ObjectIds) for `POST`/`DELETE /tie-break/draws` — see [07-SCORING-ENGINE.md](../07-SCORING-ENGINE.md) |
| `scoring.validator.js` | `/api/scoring` — note `POST /api/admin/scores/save`, `/api/judge/scores/save`, `/api/public/save-score` deliberately have **no** body validator; `saveScores` does its own authorization/shape checks inline in the controller — see [07-SCORING-ENGINE.md](../07-SCORING-ENGINE.md) |

## Known inconsistency

Not every registration flow enforces the same password strength — see
GOTCHAS.md: coach registration's inline validator (in `coach.routes.js`,
not a `coach.validator.js` file) only checks length; player registration
uses `common.validator.js`'s `password()`, which additionally requires
upper+lower+digit.

## Change guidance

- New validated field: prefer composing from `common.validator.js` over a
  bespoke inline chain — inconsistency here is exactly how the
  password-strength gap above happened.
- Before adding a validator export, check whether the route you're building
  it for already exists — this directory has several orphaned exports (see
  above) from validators written ahead of, or after removal of, their route.

## Since the last pass (2026-11-11, against `f5465b4`)

- `judge.validator`: the level is International, National, State or District
  only.
- `competition.validator`: seven levels.

## Since the last pass (2026-12-22, against `decb4c0`)

- **Custom age groups** (`efc9a24`): `Competition.customAgeGroups` (name, age range on 31 Dec, Boys/Girls/both); every entry/score/seat/order/tie-break/final stores the stable `Custom…` key. One write path: `utils/data/custom-age-groups.util`; keys validated by `AGE_GROUP_PATTERN`; a group with entries cannot be removed; admins may switch groups but not define them. Web: rows on the competition form; pickers via `getFilteredAgeGroups`, labels via `ageGroupLabel`.
- **Finals and reopened teams** (`80f2927`, migration 018). Competition II is one "All ages" final per gender again: top 2 of every age group by the sum of all apparatus, no team cap (Comp III unchanged: top 10 per apparatus + age group, max 2 per team). `Competition.perAgeGroupFinals` keeps started per-age finals readable. Finals run player-wise: `PerformanceOrder.athleteOrder` is one flat order; `PUT /lots/players` without `teamId` re-sequences it; team orders are refused for II/III. `registeredTeams.paidEntries` records who paid (Razorpay verify, discount code, SA add-player, SA reopen stamps the squad); the fee skips paid players, and `POST /api/coaches/payments/resubmit` relocks with nothing new to pay. Edit My Score shows one edit fewer than allowed ("2 of 2"); kept marks show two decimals.
- **Walk-in desk v2** (`3f1b45c`): Competition → Coach & team → Team status → Players → Payment → Slip. A submitted team can be unlocked at the desk (Super Admin, or an Admin of that meet) with a reason in History; one reopen rule in `services/registration/team-reopen.service` serves Fix and the desk. Players tab: Scan / Excel (exceljs template + reader) / Register player (no email, coach default password). Late fee per new player.
- **Password Help Desk** (`62125dc`): `PasswordResetRequest` keeps each reset/email-change code AES-GCM encrypted (wiped on use, newer code, 5th wrong guess, cancel, expiry; TTL 7 days). `PasswordHelpdeskService` + `/api/superadmin/helpdesk/*` and `/api/admin/helpdesk/*` (list, search, new code, temporary password, change email); scope on the server (SA: all but the owner; Admin: players/coaches/judges of their meets). Flag `PASSWORD_HELPDESK_ENABLED` (default on). Web: "Help Desk" tab on SA and Admin dashboards.
- **Durable email count** (`687a373`): `EmailSendLog` (TTL 48 h) and `EmailSettings` (`_id 'main'`: dailyLimit 500, reserve 100, `quotaExhaustedUntil`) shared by every VM; `EmailLedger.reserve()` never overshoots; DB calls time out at 2 s and never block a send. `sendEmail` takes a `kind`. `PUT /api/superadmin/helpdesk/email-settings` (History `EMAIL_SETTINGS_UPDATED`).
- **Overall Team Championship** (`a18c46e`, `53e915e`, `3c01e63`): `GET /api/public/overall-team-championship?competitionId&gender`; engine `rankOverallTeamChampionship` built on `scoreTeam` (`utils/scoring/team-championship.util.js`). A slot = one age group × one Comp I apparatus of that gender; best 3 (4-player team) or best 5 (6-player) per slot, summed. Teams complete in every slot rank above short ones; "Provisional" while any entered athlete awaits a published score. Shown and ranked to two decimals. Web: `components/scores/OverallTeamChampionshipBoard.jsx`, new tab on PublicScores.
- **Desk bulk Excel import** (`071235b`): MKXL2 template, one Players sheet (CSV too). `POST /api/desk/excel/preview` (writes nothing), `/start` (re-checks the fingerprint, 409 `PREVIEW_CHANGED`), `/report` (.xlsx, no passwords). Re-uploads map as "Already mapped"; an existing coach's sheet passwords are ignored; one summary mail per coach. See [modules/walk-in-desk.md](walk-in-desk.md) and `docs/walk-in-excel-bulk-import/PLAN.md`.
