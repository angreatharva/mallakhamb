---
doc: modules/utils
covers:
  - src/utils/**
read_when: "looking for an existing helper before writing a new one, especially anything touching ids, apparatus, dates, or PII projection"
depends_on: [03-DOMAIN-MODEL, 06-AUTH-AND-SECURITY, 07-SCORING-ENGINE]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

## Purpose

Five subdirectories, split by concern. `utils/auth/` and `utils/security/`
are covered in [modules/auth.md](auth.md); `utils/scoring/` in
[07-SCORING-ENGINE.md](../07-SCORING-ENGINE.md). This doc covers
`utils/data/` and `utils/validation/` in full, plus an index of everything
else for discoverability.

## `utils/data/` — full index

| File | Exports | One-line contract |
|---|---|---|
| `apparatus.util.js` | `apparatusList`, `toCanonicalApparatus`, `isCanonicalApparatus` | Reads/writes the 3-shape `registeredTeams[].players[].apparatus` field — **the** canonical shape is the per-competition-type object; see [03-DOMAIN-MODEL.md](../03-DOMAIN-MODEL.md) |
| `competition-apparatus.util.js` | `normalizeApparatusByGender`, `applyApparatusByGender`, `offeredApparatus`, `hasGenderApparatus` | Which apparatus a **meet** runs per type **and gender** (`Competition.apparatusByGender`). `applyApparatusByGender(body, types)` stores it and derives `apparatusConfig` (the union of both genders) so the two can't disagree. `offeredApparatus(competition, type, gender)` falls back, for a meet saved before the split, to the per-type list minus what COP bars that gender from (Hanging for women) — what the coach dashboard offered before |
| `day-boundary.util.js` | `toDate`, `endOfUtcDay`, `startOfUtcDay` | UTC calendar-day edges — shared by the fee window (`payment.config.js`) and the competition lock (`competition-lock.util.js`) so the two boundaries can never drift. `Web/src/utils/scoring/{competitionFee,competitionLock}.js` mirror these for the browser — keep the two sides in step |
| `judge-assignment.util.js` | `SEQUENCE_JUDGE_TYPES`, `MINIMUM_PANEL_SEATS`, `PANEL_JUDGE_TYPES` (re-exported from `scoring/judge-slip.util`), `loadAssignments`, `assignmentCoversCategory`, `resolveAssignment`, `hasAnyRole`, `competitionsFor` | The single definition of "what can this judge do," used by auth middleware, socket auth, and the scoring controller alike — see [06-AUTH-AND-SECURITY.md](../06-AUTH-AND-SECURITY.md). `MINIMUM_PANEL_SEATS` = Senior Judge, Judge 1, Judge 2, Scorer, **Time Keeper** (required since 2026-09-26; may be the Scorer's own account). Seat numbers/types themselves live in `config/judge-seats.js` |
| `player-login-id.util.js` | `baseLoginId`, `nextFreeLoginId`, `siblingsPattern`, `normalizeLoginId`, `namePart`, `birthPart`, `LOGIN_ID_PATTERN`, `looksLikeEmail`, `emailTypeOf`, `OWN_EMAIL_CLAUSE`, `COACH_RELATION`, `isCoachRegistered`, `COACH_REGISTERED_CLAUSE` | The Player ID (`firstname.lastname.ddmmyy[.N]`) and the email-type helpers. Use `emailTypeOf` rather than reading `emailType` — `.lean()` skips the `self` default. See [modules/accounts.md](accounts.md) |
| `objectid.util.js` | `isValidObjectId`, `convertToObjectId`, `convertMultipleToObjectId`, `createObjectIdError`, `validateAndConvertObjectId`, `idStr` | `idStr(value)` is the one id-to-comparable-string helper — used to exist 3 times verbatim across the codebase before consolidation |
| `pagination.util.js` | `paginate`, `getPaginationMeta` (unused — nothing calls it), `pageMeta` | `pageMeta(total,page,limit)` is the pagination envelope actually returned everywhere (`{total,page,pages}`) — spread it beside the named collection |
| `request-context.util.js` | `competitionIdFromRequest` | The one fallback chain (token > fallback param > query > body > user fields > judge assignment) that used to be duplicated with subtly different orderings across `admin.controller.js` and `performance-order.controller.js` |
| `scoring-room.util.js` | `SCORING_ROOM_PREFIX`, `DEFAULT_COMPETITION_TYPES`, `assignmentCompetitionTypes`, `scoringRoomIds`, `normalizeCompetitionType`, `alternateRoomId` | Socket room-id construction — see [08-REALTIME-SOCKETS.md](../08-REALTIME-SOCKETS.md) for the longest-first-match bug this fixed |
| `team-visibility.util.js` | `isSubmittedRegistration`, `findSubmittedRegistration`, `registeredPlayerIds` | The one definition of "this team has finished registering" — `isSubmitted===true && isActive!==false`; "not submitted" and "no such team" must look identical from outside |
| `user-projection.util.js` | (`SENSITIVE_USER_FIELDS` now also strips `playerDefaultPassword`) `JUDGE_PUBLIC_FIELDS`, `JUDGE_ACCOUNT_CARD_FIELDS`, `flattenJudgeAccount`, `fullName`, `coachCard`, `enteredPlayerCard`, `toMongoProjection`, `stripSlipBreakdowns`, `SENSITIVE_USER_FIELDS`, `stripSensitiveFields`, `SUBMITTED_TEAM_COACH_FIELDS`/`SUBMITTED_TEAM_PLAYER_FIELDS` (+`_LIST` variants), `projectFields` | The security-control allow-lists — see below |

### `user-projection.util.js` in detail — this is a security control, not a convenience

Extracted from `admin.service.js` specifically so the scoring service could
share it rather than keep a second copy — **a duplicated security control is
one that drifts**, and these lists are what stop coach/minor-athlete
credentials and PII from reaching the wire (CRIT-4). `projectFields(doc,
allowedFields)` is the enforcement point: it calls `.toObject()` itself
(which does **not** run a schema `toJSON` transform) and only copies
allow-listed keys across — this is the actual safety net for populated
documents, not the schema transform, since `BaseRepository` reads are
`.lean()` anyway (see [04-DATA-MODEL.md](../04-DATA-MODEL.md)).
`stripSensitiveFields`/`SENSITIVE_USER_FIELDS` (`password`,
`resetPasswordToken`, `resetPasswordExpires`, `resetPasswordAttempts`,
`loginAttempts`, `lockUntil`)
is the equivalent post-hoc strip for login responses, which deliberately
re-select those fields to check them and must scrub them before responding.
`flattenJudgeAccount` composes a populated `judgeAccount` back onto its
assignment so every judge-facing consumer can keep reading `judge.name`
without knowing identity moved to a separate model.

## `utils/validation/sanitization.util.js`

`sanitizeQueryParam`, `escapeHtml`, `stripHtml`, `normalizeEmail`,
`sanitizeString`, `sanitizeName`, `sanitizeText`, `sanitizeUserData`,
`sanitizeCompetitionData`, `sanitizeTeamData`, `isValidGender`/
`isValidAgeGroup` (reads `GENDERS`/`AGE_GROUPS` from `cop-rules.js` —
deliberately, so the sanitizer's whitelist can't drift from the schema
enums), `isValidCompetitionType`/`isValidCompetitionStatus`,
`sanitizeMongoQuery` (rejects any non-primitive value, closing off operator
injection through a query object).

## Other subdirectories (full detail elsewhere)

- `utils/auth/` (`otp.util.js`, `token.util.js`, `user-repository-resolver.js`) — [modules/auth.md](auth.md)
- `utils/security/` (`cookie.util.js`, `login-response.util.js`, `login-security.util.js`, `account-lockout.util.js`, `token-invalidation.util.js`, `competition-access.util.js`, `competition-lock.util.js`) — [modules/auth.md](auth.md), [modules/competition.md](competition.md)
- `utils/scoring/` — all in [07-SCORING-ENGINE.md](../07-SCORING-ENGINE.md):
  - `calculation.util.js` — panel-size-aware COP arithmetic.
  - `judge-slip.util.js` — slip building; `breakdownForJudge` (each judge's own breakdown in the post-save broadcast).
  - `player-row.util.js` — `enrichPlayerScore`, `rankPlayerRows(rows, type, { draws })`.
  - `ranking.util.js` — standard ranking, per-apparatus standings.
  - `team-championship.util.js` — best 3 / best 5 per apparatus, the squad cap (`TEAM_SIZES`, `hasRoomInSquad`, `rankTeamChampionship`).
  - `tie-breaker.util.js` — 3-judge time, then COP 1.12.1–1.12.3, then a recorded lucky draw (`tieGroupKey`, `separatedByLuckyDraw`).

## Change guidance

- Before writing a new id-comparison, apparatus-shape, or date-boundary
  helper: check `utils/data/` first — three of the most-duplicated bugs in
  this codebase's history were fixed by consolidating exactly this kind of
  helper into one place.
- A new field that should never reach an anonymous or cross-role client:
  add it to the relevant deny-list/allow-list in `user-projection.util.js`,
  don't rely on the schema's `toJSON` transform (it doesn't run on `.lean()`
  reads, which is most of them).

## Since the last pass (2026-11-11, against `f5465b4`)

- New `utils/auth/team-coach.util.js` (`teamCoachOf(req)`) and
  `utils/scoring/seated-panel.util.js`.
- `cookie.util`: per-role cookie pairs. `user-projection.util`: reset-code
  fields are kept out.

## Since the last pass (2026-12-22, against `decb4c0`)

- **Finals per gender + age group** (`6fcbeab`, migration 017), later reversed for Competition II by `80f2927`. What stays: `Competition.allAgesFinals` flags meets whose All-ages final had already started, and judge-seat unique keys now include `competitionTypes`.
- **Comp II top 10 / max 2 per team** (`bc2aeba`), superseded by `80f2927`. Kept: a final whose first score was saved before its list existed now gets its list, frozen.
- **Custom age groups** (`efc9a24`): `Competition.customAgeGroups` (name, age range on 31 Dec, Boys/Girls/both); every entry/score/seat/order/tie-break/final stores the stable `Custom…` key. One write path: `utils/data/custom-age-groups.util`; keys validated by `AGE_GROUP_PATTERN`; a group with entries cannot be removed; admins may switch groups but not define them. Web: rows on the competition form; pickers via `getFilteredAgeGroups`, labels via `ageGroupLabel`.
- **Super Admin refresh** (`884beba`): refresh issues the identity type (`admin`) and writes cookies under the session role (`superadmin`); logout clears the request's role cookies; the resolver also accepts legacy `superadmin` tokens. Before, every SA request 500'd after the first refresh.
- **Finals and reopened teams** (`80f2927`, migration 018). Competition II is one "All ages" final per gender again: top 2 of every age group by the sum of all apparatus, no team cap (Comp III unchanged: top 10 per apparatus + age group, max 2 per team). `Competition.perAgeGroupFinals` keeps started per-age finals readable. Finals run player-wise: `PerformanceOrder.athleteOrder` is one flat order; `PUT /lots/players` without `teamId` re-sequences it; team orders are refused for II/III. `registeredTeams.paidEntries` records who paid (Razorpay verify, discount code, SA add-player, SA reopen stamps the squad); the fee skips paid players, and `POST /api/coaches/payments/resubmit` relocks with nothing new to pay. Edit My Score shows one edit fewer than allowed ("2 of 2"); kept marks show two decimals.
- **Custom group names** (`0625fa4`): a custom name clashes with a COP name only for a ticked gender that runs that COP bracket (Boys-only 'Under 16' is allowed).
- **Walk-in desk v2** (`3f1b45c`): Competition → Coach & team → Team status → Players → Payment → Slip. A submitted team can be unlocked at the desk (Super Admin, or an Admin of that meet) with a reason in History; one reopen rule in `services/registration/team-reopen.service` serves Fix and the desk. Players tab: Scan / Excel (exceljs template + reader) / Register player (no email, coach default password). Late fee per new player.
- **Custom groups allow play-up** (`681cf99`, owner 2026-12-05): a player may enter any custom group whose upper age is ≥ theirs; `minAge` no longer refuses anyone. Server `utils/data/age-eligibility.util.js` and Web `utils/competition/ageEligibility.js` changed together.
- **Judge marks never wiped; exact tolerance** (`2dd751e`, F1–F6): Edit My Score never opens a blank slip when the panel read fails; Final Submit locks the server-held marks and is refused while a seated judge has no mark; a gap exactly equal to the tolerance is within it (compared in thousandths, both stacks); a slip must total the sum of its marks, 0–10, no negative marks or fractional counts; re-sending the same slip does not use an edit.
- **Overall Team Championship** (`a18c46e`, `53e915e`, `3c01e63`): `GET /api/public/overall-team-championship?competitionId&gender`; engine `rankOverallTeamChampionship` built on `scoreTeam` (`utils/scoring/team-championship.util.js`). A slot = one age group × one Comp I apparatus of that gender; best 3 (4-player team) or best 5 (6-player) per slot, summed. Teams complete in every slot rank above short ones; "Provisional" while any entered athlete awaits a published score. Shown and ranked to two decimals. Web: `components/scores/OverallTeamChampionshipBoard.jsx`, new tab on PublicScores.
- **Comp II/III per-athlete lock** (`e66aa16`): the Scorer and Time Keeper get only the tapped finalist. The Scorer's Lock & Submit in II/III sets `playerScores.scorerLocked` on that row only; saves refuse writes to a locked row, published results count it as locked (`utils/scoring/published-score.util.js`), every admin unlock clears it. Comp I keeps the per-apparatus lock.
- **Invite-only meets** (`221eddb`): State, National and International meets accept a coach only if invited (`Competition.invitedCoaches`, `utils/competition/coach-invite.util.js`) or already entered; both registration endpoints 403 otherwise, and the coach paper form follows; the walk-in desk is exempt. `GET/PUT /api/admin/invited-coaches` and `/api/superadmin/invited-coaches?competitionId`. Web: `components/admin/InvitedCoachesPanel.jsx` on the Teams tab.
- **Desk bulk Excel import** (`071235b`): MKXL2 template, one Players sheet (CSV too). `POST /api/desk/excel/preview` (writes nothing), `/start` (re-checks the fingerprint, 409 `PREVIEW_CHANGED`), `/report` (.xlsx, no passwords). Re-uploads map as "Already mapped"; an existing coach's sheet passwords are ignored; one summary mail per coach. See [modules/walk-in-desk.md](walk-in-desk.md) and `docs/walk-in-excel-bulk-import/PLAN.md`.
