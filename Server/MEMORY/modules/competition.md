---
doc: modules/competition
covers:
  - src/services/competition/**
  - src/controllers/competition.controller.js
  - src/routes/competition.routes.js
  - src/utils/security/competition-access.util.js
  - src/utils/security/competition-lock.util.js
read_when: "changing competition CRUD, the fee/lock policy modules, or the /api/competitions surface"
depends_on: [03-DOMAIN-MODEL, 06-AUTH-AND-SECURITY]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

## Purpose

`src/services/competition/` holds the meet lifecycle: CRUD
(`competition.service.js`), the status mirror/sweeper
(`competition-status.service.js`, see
[01-ARCHITECTURE.md](../01-ARCHITECTURE.md) and
[08-REALTIME-SOCKETS.md](../08-REALTIME-SOCKETS.md)), registration CRUD
(`registration.service.js`, see [09-PAYMENTS.md](../09-PAYMENTS.md)), and
the running-order subsystem (`performance-order.service.js`, see
[07-SCORING-ENGINE.md](../07-SCORING-ENGINE.md)). This doc covers
`competition.service.js` and the two policy utils that gate access to a
competition, which don't live under `services/competition/` but are the
modules every write route in this domain depends on.

## `competition.service.js` — full method map (709 lines)

| Method | Contract |
|---|---|
| `createCompetition` | Validates, strips superadmin-only fee fields, runs `applyApparatusByGender` (stores `apparatusByGender`, derives `apparatusConfig`), persists |
| `updateCompetition` | Persists partial updates, through the same `applyApparatusByGender` (against the stored `competitionTypes`) |
| `deleteCompetition` | — |
| `getCompetitionById` | Single read, cached |
| `getCompetitions` | List, cached |
| `updateCompetitionStatus` | Validates the transition against `validateStatusTransition` |
| `getUpcomingCompetitions`/`getActiveCompetitions`/`getCompetitionsByStatus`/`getOpenCompetitions` | Filtered reads |
| `validateDates` | `startDate`/`endDate` ordering |
| `determineStatus` | Computes a status from dates |
| `validateStatusTransition` | Guards illegal status jumps |

**`assignAdmin`/`removeAdmin` — fixed 2026-09-23.** These now exist,
mirroring `SuperAdminService.assignAdminToCompetition`/
`removeAdminFromCompetition`'s bidirectional-update pattern (competition's
`admins[]` and admin's `competitions[]` both updated, cache invalidated,
populated result returned). Before this fix,
`competition.controller.js`'s `assignAdmin`/`removeAdmin` handlers called
these methods and got a `TypeError` on every call (caught by `asyncHandler`
→ 500) — `SuperAdminService`'s equivalents (still reachable separately via
`/api/superadmin/competitions/:id/admins`) were the only working path.
Regression tests: `tests/unit/services/competition/competition.service.test.js`.

Emits `COMPETITION_CREATED` via `.broadcast()` (global, reaches everyone —
live) and `COMPETITION_UPDATED`/`COMPETITION_STATUS_UPDATED` via
`emitToRoom('competition:${id}')` — **note the colon**, which differs from
every other emitter's underscore spelling (`competition_${id}`) and, on top
of that, no socket ever joins either form of this room — see
[08-REALTIME-SOCKETS.md](../08-REALTIME-SOCKETS.md).

## `competition.controller.js`/`competition.routes.js` — route table

`/api/competitions` (also gets `userLimiter`):

| Method | Path | Auth | Lock guard |
|---|---|---|---|
| POST | `` | requireAdmin | — |
| GET | `` | authMiddleware | — |
| GET | `/upcoming` | public | — |
| GET | `/status/:status` | authMiddleware | — |
| GET | `/:id` | authMiddleware | — |
| PUT | `/:id` | requireAdmin | `{param:'id'}` |
| DELETE | `/:id` | requireAdmin | `{param:'id'}` |
| PATCH | `/:id/status` | requireAdmin | `{param:'id'}` |
| POST | `/:competitionId/register` | requireCoach | `{param:'competitionId'}` |
| DELETE | `/:competitionId/register/:teamId` | requireCoach | `{param:'competitionId'}` |
| POST | `/:competitionId/teams/:teamId/players` | requireCoach | `{param:'competitionId'}` |
| DELETE | `/:competitionId/teams/:teamId/players/:playerId` | requireCoach | `{param:'competitionId'}` |
| GET | `/:competitionId/teams/:teamId` | authMiddleware | — |
| GET | `/:competitionId/registrations` | requireAdmin | — |
| POST | `/:id/admins` | requireAdmin | `{param:'id'}` — **500s, see above** |
| DELETE | `/:id/admins/:adminId` | requireAdmin | `{param:'id'}` — **500s, see above** |

`competition.validator.js` is imported with a `startAgeGroup` validator that
`competition.routes.js` never actually uses (dead import).

## Policy modules every competition-scoped write depends on

### `utils/security/competition-access.util.js` — "who may act on this meet"

Header states the rule precisely: a competition is an access boundary for
**admins and nobody else**. Admin — scoped via `Admin.competitions[]`
(the one authoritative implementation; two now-dead duplicates,
`AdminService.hasAccessToCompetition` and `Admin.hasAccessToCompetition`,
existed before this consolidation). Superadmin — every meet, by role.
Judge — **not** handled by this module at all; a judge's clearance is their
seat (`JudgeService.setCompetitionContext`/`judgeHoldsSeatAt`), never an
account field. Coach/player — **deliberately never scoped this way**: a
coach registers a squad for a meet they have no prior relationship to, and
requiring membership first would make first registration impossible;
protection is per-resource ownership downstream instead.

`SUPERADMIN_ROLES = ['superadmin','super_admin']` (both spellings exist in
real data). `isSuperAdmin(user, userType)` — true if either the token's
`userType` claim or `user.role` (lowercased) matches.
`isCompetitionScoped(userType)` — true only for admin/superadmin.
`mayActOnCompetition(user, userType, competitionId)` — non-scoped types pass
immediately; superadmin always passes; else requires the id present
(string-compared) in `user.competitions[]`.

### `utils/security/competition-lock.util.js` — "is this meet still writable"

`isCompetitionLocked(competition, at=now)` — strictly **after**
`endOfUtcDay(endDate)`, so the final millisecond of the end date is still
writable, matching `payment.config.js`'s `resolveFeeWindow` comparison
exactly (both derive from `utils/data/day-boundary.util.js` so the two
boundaries can never drift — see [09-PAYMENTS.md](../09-PAYMENTS.md)). A
missing `endDate` does **not** lock (defensive-only case; every other access
rule still applies underneath). `LOCKED_STATUS = 423`, `LOCKED_CODE =
'COMPETITION_LOCKED'` — 423, not 403, specifically because the SPA already
treats a 403 mentioning a competition as "stale context" and redirects to
competition selection, which would effectively log out an admin legitimately
*reading* a locked meet. `mayBypassCompetitionLock(user, userType)` is
literally `isSuperAdmin(user, userType)` — reused, not reimplemented, so the
two role-spelling variants are handled identically in both rules.
`describeCompetitionLock`/`lockedMessage` build the response shape,
including the competition name and its UTC close date (the commonest way to
see this message is having the wrong competition selected).

## Change guidance

- Any new competition CRUD field: add to `Competition.js` schema, then
  `competition.service.js`'s create/update paths, then the validator.
- `assignAdmin`/`removeAdmin` are implemented as of 2026-09-23 (see above) —
  if you touch the bidirectional-update logic, keep it in sync with
  `SuperAdminService.assignAdminToCompetition`/`removeAdminFromCompetition`,
  which duplicates the same pattern independently rather than delegating to
  this class.
- New competition-scoped write route: always pair
  `requireUnlockedCompetition({param:'id'})` (or the default
  `competitionIdFromRequest` chain, if the route doesn't carry the id in a
  param) with the appropriate role guard — see
  [06-AUTH-AND-SECURITY.md](../06-AUTH-AND-SECURITY.md).

## Since the last pass (2026-12-22, against `decb4c0`)

- **Custom age groups** (`efc9a24`): `Competition.customAgeGroups` (name, age range on 31 Dec, Boys/Girls/both); every entry/score/seat/order/tie-break/final stores the stable `Custom…` key. One write path: `utils/data/custom-age-groups.util`; keys validated by `AGE_GROUP_PATTERN`; a group with entries cannot be removed; admins may switch groups but not define them. Web: rows on the competition form; pickers via `getFilteredAgeGroups`, labels via `ageGroupLabel`.
- **Finals and reopened teams** (`80f2927`, migration 018). Competition II is one "All ages" final per gender again: top 2 of every age group by the sum of all apparatus, no team cap (Comp III unchanged: top 10 per apparatus + age group, max 2 per team). `Competition.perAgeGroupFinals` keeps started per-age finals readable. Finals run player-wise: `PerformanceOrder.athleteOrder` is one flat order; `PUT /lots/players` without `teamId` re-sequences it; team orders are refused for II/III. `registeredTeams.paidEntries` records who paid (Razorpay verify, discount code, SA add-player, SA reopen stamps the squad); the fee skips paid players, and `POST /api/coaches/payments/resubmit` relocks with nothing new to pay. Edit My Score shows one edit fewer than allowed ("2 of 2"); kept marks show two decimals.
- **Entries Excel, lots ZIP, late lots** (`5d3877d`): SA Teams tab "Download entries (Excel)" (one row per paid team; `services/export/entries-lots-export.service.js`); Lots page "Download all lots (ZIP)" (Admin + SA, one sheet per type/gender/age group, Team Lot | Team). A team or athlete added after a draw gets the next lots after the highest drawn, in arrival order — derived on every read in `performance-order.service`, so Lots page, judges and ZIP agree; a redraw renumbers.
- **Invite-only meets** (`221eddb`): State, National and International meets accept a coach only if invited (`Competition.invitedCoaches`, `utils/competition/coach-invite.util.js`) or already entered; both registration endpoints 403 otherwise, and the coach paper form follows; the walk-in desk is exempt. `GET/PUT /api/admin/invited-coaches` and `/api/superadmin/invited-coaches?competitionId`. Web: `components/admin/InvitedCoachesPanel.jsx` on the Teams tab.
