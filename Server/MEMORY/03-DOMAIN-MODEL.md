---
doc: 03-DOMAIN-MODEL
covers:
  - src/models/**
  - src/config/cop-rules.js
  - src/config/competition-levels.js
  - src/config/judge-seats.js
read_when: "you need to understand an entity's meaning, lifecycle, or relationships before changing behavior around it — not just its schema shape (see 04-DATA-MODEL for schema/index detail)"
depends_on: []
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

## The entities, in one paragraph each

**Competition** (a "meet") is the aggregate root for everything event-scoped:
level (`COMPETITION_LEVELS` in `config/competition-levels.js`: district / state /
national / international / **dso** (District Sports Office) / **university** —
a filter on the post-login level chooser, never a permission; the Web mirror
`utils/competition/levels.js` has a sync test), the `competitionTypes` it runs
(`competition_1`/`_2`/`_3`, i.e. "Competition I/II/III"), which apparatus each
gender competes on per type (`apparatusByGender`, a Map `{ competition_1:
{ Male: [...], Female: [...] } }` — the source of truth when present;
`apparatusConfig`, the old per-type list, is **derived** from it on write as the
union of both genders so older readers keep working; meets saved before the
split fall back to `apparatusConfig` for both genders — see
`utils/data/competition-apparatus.util.js`), `maxTeamSize` (4 or 6, set by the
superadmin per meet: the per-gender + age-group squad cap **and** the Team
Championship count — 4 → best 3 per apparatus, 6 → best 5; absent on old meets,
which read as 6 and uncapped), fee schedule, and — critically —
`registeredTeams[]`, an **embedded array that is the sole source of truth for
who is entered**. `Team` and `Player` carry no back-reference to `Competition`;
you cannot ask a team "which meets are you in", only ask a meet "which teams
are registered". `status` (`upcoming`/`ongoing`/`completed`) is a stored,
service-maintained mirror of a read-only-derived fact — see "the lock" below.

**Team** is a coach's squad, existing independently of any competition
(`name`+`coach` unique). A team's *competition-specific* facts (which players
are entered, whether the entry is submitted+paid, payment IDs) live in
`Competition.registeredTeams[]`, not on Team — a stale header comment in
`Team.js:8` calls this a separate "CompetitionTeam model," but no such model
exists; it was folded into the embedded array. Don't go looking for it.

**Player** is an athlete account, owned by exactly one `Team` (`Player.team`).
The account carries a default `gender`/`ageGroup`, but **the competition
ENTRY's gender/ageGroup — stored per-player inside
`Competition.registeredTeams[].players[]` — is authoritative for scoring and
judging**, not the account field (see *Entry vs Account
Gender* in project memory; a play-up
athlete is the reason this split exists — `Player.hasPlayedUpBefore` +
`lockedAgeGroup` implement the one-way "once you play up you can't play down
again" rule).

**Coach** owns zero-or-more `Team`s and is the principal who registers/pays for
a team's entry in a competition.

**Admin** / **superadmin** — `Admin.role` distinguishes them (not a separate
model). Admin's authority is scoped to `Admin.competitions[]`; superadmin
bypasses that scope entirely (see
[06-AUTH-AND-SECURITY.md](06-AUTH-AND-SECURITY.md) and *Competition Scope
Enforcement*).

**Judge vs JudgeAccount — two models, easy to confuse, deliberately split.**
`JudgeAccount` (Mongo collection literally named `judges`) is the **person**:
credentials, profile, one shared `loginAttempts`/`lockUntil` lockout pair
across every panel they sit on. `Judge` (Mongo collection literally named
`judgeassignments`) is a **panel seat**: one document per
(competition, gender, ageGroup, apparatus, judgeNo), pointing at the
`JudgeAccount` filling it (`judgeAccount: null` = empty seat). One person can
hold many `Judge` seats. Seat types and numbers live in `config/judge-seats.js`:
Senior Judge 1, Judge 1–4 = 2–5 (the five that **evaluate**), Scorer 6,
**Time Keeper 7** (the two that only record and never count in panel size).
Both recording seats are required on a panel, and they are the one pair a
single person may hold together (`SHAREABLE_SEATS`, `maySeatTogether`);
everywhere else it is one person, one seat. The Time Keeper's stopped time is
relayed to the Scorer's sheet over the scoring room (socket `time_record`), not
persisted by the Time Keeper. Never confuse the collection names with the model
names — they're swapped on purpose (see `Judge.js:86-102`,
`JudgeAccount.js:123-135` for the renaming-risk warnings). See *Judge
Accounts*, *Panel Apparatus
Scope* in project memory.

**Score** is one document per (team, gender, ageGroup, competition,
competitionType) — note `competitionType` is part of the uniqueness identity
(`score_identity_unique`) but **not** apparatus: one Score document holds
`playerScores[]` covering all three apparatus for that team/category, with
per-apparatus lock state in `lockedApparatus[]` separate from the
whole-sheet `isLocked`. See [07-SCORING-ENGINE.md](07-SCORING-ENGINE.md) for
the calculation/ranking detail this model supports.

**TieBreakDraw** records the result of a **physical** lucky draw (COP 1.12.4,
and the 3-judge "same time" rule) for one group of tied athletes in one
standing: identity `(competition, gender, ageGroup, competitionType slug,
apparatus, groupKey)`, where `groupKey` is the group's sorted player ids. The
ranking engine applies its `order` only while the rules still leave exactly
those athletes level, so a later score correction retires it. Written only by
admins / superadmins (Scores → Individual Rankings).

**PerformanceOrder** is the running order (who performs when) for a category —
identity is `(competition, gender, ageGroup, competitionType)`, deliberately
**not** apparatus, so one order serves all three apparatus views of that
category. Two different roles write disjoint halves of the same document:
Admin draws lots → `lotNo`; Senior Judge/Scorer re-sequence by dragging →
`position` only, `lotNo` untouched. See *Running Order &
Lots*.

**Transaction** is an append-only financial record, always competition-scoped,
tagged by `source` (`coach`/`superadmin`) and `type`
(`team_submission`/`player_add`/`other`) — see
[09-PAYMENTS.md](09-PAYMENTS.md).

**RefreshToken** stores only a SHA-256 hash of the token, grouped into a
rotation `family` (UUID) for reuse-detection, with a Mongo TTL index doing the
expiry cleanup. See [06-AUTH-AND-SECURITY.md](06-AUTH-AND-SECURITY.md).

**AuditLog** is an append-only admin-action trail (`adminId`, `action`,
`resource`, `details`), createdAt-only timestamps.

## Shared enum vocabulary — `src/config/cop-rules.js`

`AGE_GROUPS = ['Under10','Under12','Under14','Under16','Under18','Above16','Above18']`
and `GENDERS = ['Male','Female']` are defined once in `cop-rules.js` and
imported everywhere a model/validator/sanitizer needs those enums — this is
deliberate so the accepted-at-the-boundary and accepted-by-the-schema lists
cannot drift apart (`src/utils/validation/sanitization.util.js:9-16`).
`cop-rules.js` also owns `toCompetitionTypeSlug`/`toCompetitionTypeDisplay` —
see the representation split below.

## Cross-cutting invariants worth knowing before you touch any of this

1. **Competition-type has two representations, and which model uses which is
   not obvious.** `Judge.competitionTypes`, `Competition.competitionTypes`,
   `Competition.startedAgeGroups[].competitionType`, and
   `PerformanceOrder.competitionType` all store the **slug** form
   (`competition_1`/`_2`/`_3`). `Score.competitionType` stores the **display**
   form (`'Competition I'`/`'II'`/`'III'`). `PerformanceOrder.js:25-29` calls
   this out explicitly. Converting between them always goes through
   `toCompetitionTypeSlug`/`toCompetitionTypeDisplay` in `cop-rules.js` — never
   hand-roll a string replace (see the scoring-room id bug this caused,
   documented in `src/utils/data/scoring-room.util.js:103-113` and *Request
   Coalescing Leak*-adjacent history).

2. **`registeredTeams[].players[].apparatus` has three live shapes on disk**
   (a bare string, a flat array, and the canonical per-competition-type
   object), because two different clients wrote two different shapes before
   the object form was declared canonical. `src/utils/data/apparatus.util.js`
   is the one place that reads/normalizes all three — `apparatusList()` to
   read, `toCanonicalApparatus()` to write, `isCanonicalApparatus()` for the
   migration to check whether a row still needs rewriting. **Never simplify
   the schema field to `[String]`** — migration 008 is the one-time backfill,
   but old rows can still lag it, so readers must keep coping with all three
   shapes indefinitely.

3. **Soft delete (`isDeleted`) exists on exactly one model: `Competition`.**
   `BaseRepository`'s automatic `isDeleted != true` filter on every read is a
   no-op for the other 10 models — don't assume "deleted" rows are hidden
   anywhere else; those models hard-delete or don't delete at all.

4. **The password-account pattern is uniform** across Admin, Coach,
   JudgeAccount, Player: `password` (bcrypt, cost 12, hashed in a
   `pre('save')` hook) and `loginAttempts`/`lockUntil` are all `select: false`
   — a query must explicitly `.select('+password')` to see them, and a
   schema `toJSON` transform strips `password`/`resetPasswordToken`/
   `resetPasswordExpires` on serialization. **That transform does NOT run on
   `.lean()` or `.toObject()` results** — since `BaseRepository` reads
   everything through `.lean()` (see 04-DATA-MODEL.md), the transform is not
   actually what protects most API responses; the allow-list projection
   helpers in `src/utils/data/user-projection.util.js`
   (`stripSensitiveFields`, `SENSITIVE_USER_FIELDS`) are what actually stand
   between a populated user document and the wire in most paths.
   Every account model (Player, Coach, Admin, JudgeAccount) now carries the
   reset trio `resetPasswordToken` / `resetPasswordExpires` /
   `resetPasswordAttempts` (`select: false`; at the attempt cap the OTP is
   discarded). Admin lacked the first two until 2026-10-07, so strict mode
   silently dropped the OTP and no admin or superadmin could ever reset — see
   [06-AUTH-AND-SECURITY.md](06-AUTH-AND-SECURITY.md#forgot-password--otp--reset).

5. **A judge's role is a property of the seat (the category being scored), not
   of the account.** One `JudgeAccount` can be Senior Judge in one category and
   a Scorer in another; `judgeType` lives on `Judge` (the assignment), never on
   `JudgeAccount`. Resolving "what can this judge do right now" always means
   resolving the assignment that matches the category in play — see
   `src/utils/data/judge-assignment.util.js` and
   [06-AUTH-AND-SECURITY.md](06-AUTH-AND-SECURITY.md).

6. **A meet's lock is computed, not just the stored `status`.** `endDate` +
   23:59 UTC is the actual boundary (`src/utils/security/competition-lock.util.js`,
   see [06-AUTH-AND-SECURITY.md](06-AUTH-AND-SECURITY.md)); `Competition.status`
   is a service-maintained mirror kept in sync by
   `competitionStatusService` (a UTC-midnight sweep + an on-lock flip) so reads
   that only look at `status` still get the right answer without recomputing
   the boundary themselves. See *Competition End-Date
   Lock*.

7. **Registration "submitted" already means "paid."** The only writer of
   `registeredTeams[].isSubmitted = true` is the Razorpay verification step
   (`coach.service.verifyPaymentAndSubmitTeam`), in the same `$set` as
   `paymentStatus: 'completed'` — there is no code path that submits without
   paying. `src/utils/data/team-visibility.util.js`
   (`isSubmittedRegistration`) is the one predicate every surface (judge
   dashboards, lot draw, public pages) must use rather than hand-rolling a
   check on `isSubmitted`/`isActive`.

8. **A player's login is the Player ID; an email signs in only if it is the
   player's own** (2026-10). `Player.emailType` is `self` | `guardian` |
   `none`; only `self` addresses are unique and only they log in. A guardian's
   address is shared by siblings. `Player.loginId` (`firstname.lastname.ddmmyy`,
   `.2` on a clash) is assigned once by a model hook and **never recomputed** —
   renaming a child would otherwise lock them out. Read `emailType` through
   `emailTypeOf()`: `.lean()` skips the `self` default on old rows. Players
   with no email get resets and email additions approved by **their current
   team's coach**; a coach-registered player's requests are that coach's
   alone, which is why coaches cannot be deactivated. See
   [modules/accounts.md](modules/accounts.md).

9. **Age eligibility is a COP rule on the server now** (2026-10,
   `cop-rules.js`): age = cut-off year − birth year, measured on 31 Dec of
   `ageCutoffYear(meet)` (`Competition.ageCutoffYear` or the start-date year);
   "Under N" includes N; a player may play up, never down. Applied **only** to
   walk-in desk submissions so far — coaches' own registrations are not
   checked. Mirrored on the Web by `ageEligibility.js` with a drift test.

## Known live defects surfaced while researching this doc (→ also in GOTCHAS.md)

- `AuditLog.adminId` has no `ref` declared on the schema, yet
  `AuditLogRepository.getAuditLogs` calls
  `.populate('adminId', 'name email username role')` on it —
  ⚠️ UNVERIFIED whether this populate silently no-ops at runtime or throws;
  worth a quick check before relying on populated audit-log reads.
- `Team.js:8`'s header comment references a "CompetitionTeam model" that does
  not exist in this codebase — pure documentation drift, ignore it (see point
  2 in the Team paragraph above).

## Open questions
- ⚠️ UNVERIFIED: whether `Coach.team` and `Team.coach` are always kept as
  exact inverses of each other, or can diverge (e.g. a coach reassigned away
  from a team they still point at). Not traced at the service-code level for
  this doc.

## Since the last pass (2026-10-30, against `4201319`)

Four owner rules changed the domain (details in the linked docs):

- **A player's team is final per competition level** (District, State, …):
  `Player.levelTeams`, one writer (`PlayerTeamService`), 409
  `TEAM_FINAL_AT_LEVEL`; only a Super Admin correction moves it —
  [modules/team.md](modules/team.md).
- **COP age rule at every squad entry**: age on **31 Dec of the year the meet
  starts** (no override any more), "Under N" includes N, own group or any
  higher one; 400 `AGE_GROUP_NOT_ALLOWED` — `utils/data/age-eligibility.util`.
- **Automatic finals**: coaches enter Competition I only. Competition II is a
  final per gender × age group (since 2026-11-14; top 10 by the sum over the
  gender's apparatus, max 2 per team, since 2026-11-15; "All ages" only on
  meets with `allAgesFinals`); Competition III is top 10 per gender × age group ×
  apparatus, max 2 per team. Lists follow locked Comp I results, but nobody is
  entered until an admin **finalizes** the final — [modules/scoring.md](modules/scoring.md).
- **`AllAges` is a CATEGORY age group, never a player's**: it exists in
  `CATEGORY_AGE_GROUPS` (Score, Judge, PerformanceOrder, TieBreakDraw,
  `startedAgeGroups`) and must be matched with `utils/data/category.util#ageMatches`.

## Since the last pass (2026-11-11, against `f5465b4`)

- **Exactly one Super Admin, the owner.** No HTTP path creates, promotes,
  demotes or deletes one, and a partial unique index on `Admin.role` backs
  that up. See [modules/superadmin-corrections.md](modules/superadmin-corrections.md).
- **Co-coaches.** `Team.coCoaches` holds co-coaches, and each one acts **as**
  the main coach. Coach-side code must address the team through
  `teamCoachOf(req)`, never through `req.user._id`.
- **Competition levels** are now seven, in the order the organisers use:
  District, Zonal, State, National, International, University, DSO
  (`config/competition-levels.js`, `95847435`).
- **Judge certification level** is now International, National, State or
  District. The validator accepts only these four. `Club` stays in the
  `JudgeAccount` enum so that old judges still save.
- **Slip edits.** Each panel judge, the Senior Judge included, can change a
  submitted slip at most **3 times** (`Score.judgeSlips.editCount`). The 4th
  attempt gets a 422. An admin or superadmin can restore the allowance. The
  Senior Judge can **no longer** override another judge's slip: HTTP returns
  403 and the socket refuses it.
- **The Scorer seat** edits only Time and Other Deduction. Everything else on
  a Scorer save comes from storage. The server decides this from the
  authenticated seat, never from the request body.

## Since the last pass (2026-12-22, against `decb4c0`)

- **Custom age groups** (`efc9a24`): `Competition.customAgeGroups` (name, age range on 31 Dec, Boys/Girls/both); every entry/score/seat/order/tie-break/final stores the stable `Custom…` key. One write path: `utils/data/custom-age-groups.util`; keys validated by `AGE_GROUP_PATTERN`; a group with entries cannot be removed; admins may switch groups but not define them. Web: rows on the competition form; pickers via `getFilteredAgeGroups`, labels via `ageGroupLabel`.
- **Finals and reopened teams** (`80f2927`, migration 018). Competition II is one "All ages" final per gender again: top 2 of every age group by the sum of all apparatus, no team cap (Comp III unchanged: top 10 per apparatus + age group, max 2 per team). `Competition.perAgeGroupFinals` keeps started per-age finals readable. Finals run player-wise: `PerformanceOrder.athleteOrder` is one flat order; `PUT /lots/players` without `teamId` re-sequences it; team orders are refused for II/III. `registeredTeams.paidEntries` records who paid (Razorpay verify, discount code, SA add-player, SA reopen stamps the squad); the fee skips paid players, and `POST /api/coaches/payments/resubmit` relocks with nothing new to pay. Edit My Score shows one edit fewer than allowed ("2 of 2"); kept marks show two decimals.
- **Walk-in desk v2** (`3f1b45c`): Competition → Coach & team → Team status → Players → Payment → Slip. A submitted team can be unlocked at the desk (Super Admin, or an Admin of that meet) with a reason in History; one reopen rule in `services/registration/team-reopen.service` serves Fix and the desk. Players tab: Scan / Excel (exceljs template + reader) / Register player (no email, coach default password). Late fee per new player.
- **Password Help Desk** (`62125dc`): `PasswordResetRequest` keeps each reset/email-change code AES-GCM encrypted (wiped on use, newer code, 5th wrong guess, cancel, expiry; TTL 7 days). `PasswordHelpdeskService` + `/api/superadmin/helpdesk/*` and `/api/admin/helpdesk/*` (list, search, new code, temporary password, change email); scope on the server (SA: all but the owner; Admin: players/coaches/judges of their meets). Flag `PASSWORD_HELPDESK_ENABLED` (default on). Web: "Help Desk" tab on SA and Admin dashboards.
- **Durable email count** (`687a373`): `EmailSendLog` (TTL 48 h) and `EmailSettings` (`_id 'main'`: dailyLimit 500, reserve 100, `quotaExhaustedUntil`) shared by every VM; `EmailLedger.reserve()` never overshoots; DB calls time out at 2 s and never block a send. `sendEmail` takes a `kind`. `PUT /api/superadmin/helpdesk/email-settings` (History `EMAIL_SETTINGS_UPDATED`).
- **Custom groups allow play-up** (`681cf99`, owner 2026-12-05): a player may enter any custom group whose upper age is ≥ theirs; `minAge` no longer refuses anyone. Server `utils/data/age-eligibility.util.js` and Web `utils/competition/ageEligibility.js` changed together.
- **Judge marks never wiped; exact tolerance** (`2dd751e`, F1–F6): Edit My Score never opens a blank slip when the panel read fails; Final Submit locks the server-held marks and is refused while a seated judge has no mark; a gap exactly equal to the tolerance is within it (compared in thousandths, both stacks); a slip must total the sum of its marks, 0–10, no negative marks or fractional counts; re-sending the same slip does not use an edit.
- **Overall Team Championship** (`a18c46e`, `53e915e`, `3c01e63`): `GET /api/public/overall-team-championship?competitionId&gender`; engine `rankOverallTeamChampionship` built on `scoreTeam` (`utils/scoring/team-championship.util.js`). A slot = one age group × one Comp I apparatus of that gender; best 3 (4-player team) or best 5 (6-player) per slot, summed. Teams complete in every slot rank above short ones; "Provisional" while any entered athlete awaits a published score. Shown and ranked to two decimals. Web: `components/scores/OverallTeamChampionshipBoard.jsx`, new tab on PublicScores.
- **No time deduction under 60 s** (`e38b7ec`, user rule 2026-12-12): only over 90 s is deducted. One rule function per stack (`getTimeDeductionForTime` server, `calculateTimeDeduction` web); Scorer sheet, admin scoring, Time Keeper note and stopwatch red state follow it. `scripts/fixUnder60TimeDeduction.js` repairs old rows (dry run by default; `--apply` needs a meet and a backup file; writes by `_id`).
- **Comp II/III per-athlete lock** (`e66aa16`): the Scorer and Time Keeper get only the tapped finalist. The Scorer's Lock & Submit in II/III sets `playerScores.scorerLocked` on that row only; saves refuse writes to a locked row, published results count it as locked (`utils/scoring/published-score.util.js`), every admin unlock clears it. Comp I keeps the per-apparatus lock.
- **Invite-only meets** (`221eddb`): State, National and International meets accept a coach only if invited (`Competition.invitedCoaches`, `utils/competition/coach-invite.util.js`) or already entered; both registration endpoints 403 otherwise, and the coach paper form follows; the walk-in desk is exempt. `GET/PUT /api/admin/invited-coaches` and `/api/superadmin/invited-coaches?competitionId`. Web: `components/admin/InvitedCoachesPanel.jsx` on the Teams tab.
- **Schools level** (`55a9063`): new `schools` level in server `config/competition-levels.js` and Web `utils/competition/levels.js` (8 levels now).
