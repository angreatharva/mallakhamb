---
doc: 06-SCREENS/judge-dashboard
covers:
  - src/pages/judge/JudgeDashboard.jsx
  - src/pages/judge/judgeCategoryOptions.js
read_when: "changing the judge landing screen, the category picker, or multi-meet switching"
depends_on: [SHARED-CONTRACTS, 09-REALTIME, 08-API-INTEGRATION]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

## What it is

`src/pages/judge/JudgeDashboard.jsx` (1204 lines), route
`/judge/dashboard`. Judge's name/seat header; a 5-rung category-ladder
picker modal (meet → Gender → Age Group → Competition Type →
Apparatus), auto-opened on first visit for a seated judge (`:165-174`);
once confirmed, a "Current Assignment" summary strip, a searchable team
list (filtered/sorted by live running order), a "Set Sequence" button
(Senior Judge/Scorer seats only, linking to `/judge/sequence`), a
"Change Category" button, and Profile/Logout. The meet list shows each meet's
place and level (`levelLabel`, `utils/competition/levels.js` — six levels incl.
DSO and University).

## Scorer + Time Keeper — the role popup (2026-09-27)

The Scorer and Time Keeper are the **one pair of seats one person may hold
together**. When the chosen category seats this person as both
(`holdsBothRecorderSeats(seatTypesFor(judgeInfo, category))`,
`RECORDER_ROLES = ['Scorer', 'Time Keeper']`), a popup of its own asks which
role to work as, right after the category is confirmed. The answer is kept in
`sessionStorage['judge_selected_role']` so a refresh doesn't ask again, and is
**cleared whenever the category changes** (a new category asks again). Until it
is answered the team list waits behind the popup; the strip then shows the
chosen role (Timer icon for the Time Keeper).

Opening a team: the **Time Keeper** goes straight to `/judge/scoring` with the
team and `isTimeKeeper: true` (like the Scorer, who gets `isScorer: true`);
for a both-seat person the popup's choice decides which flag is set. The
dispatcher in `JudgeScoring.jsx` reads those flags — see
[judge-scoring.md](judge-scoring.md) and
[time-keeper-scoring.md](time-keeper-scoring.md).

## Multi-meet switching — a genuinely significant, safety-relevant flow

A judge can be seated at multiple competitions. `selectCompetition`
(`:293-363`) re-issues a **competition-scoped auth token** via
`judgeAPI.setCompetition(nextId)` — because `x-competition-id` is
derived server-side from the token claim, not client state — rewrites
the stored `judge_user`, and **clears every downstream sessionStorage
selection** so a stale category from the old meet can't survive into
the new one. Comment (`:338-347`) is explicit this must be persisted at
**switch-time, not confirm-time** — a reload mid-flow could otherwise
show a category from a meet the token is no longer scoped to. This is
the one place `login(nextJudge, token, 'judge')` gets called outside
the actual login flow — it re-authenticates the session in place.

## Assignments are fetched live, not from the login session

`judgeAPI.getAssignments()` (`:149-163`), not the stored login session
— comment explains the stored session only reflects assignments as of
login, so a judge seated mid-event by an organiser wouldn't see the new
panel without a live fetch.

## Apparatus resolution priority

(`availableApparatus`) Seat's own named apparatus (legacy) > what the meet
runs **for this gender** in this type (`offeredApparatus(activeCompetition,
type, gender)` from `utils/scoring/apparatus.js`, which reads
`apparatusByGender` and falls back to the per-type `apparatusConfig` for a
meet saved before the split) > what registered athletes of this gender and age
group actually hold. Explicit
past-bug note: `judgeInfo.competition` is stored as a bare id string,
so an old lookup `judgeInfo.competition?.apparatusConfig?.[type]` was
always `undefined` — `activeCompetition` (the full stored competition
document) is read separately specifically to fix this.

## Ladder auto-answer effect

(`:373-412`) Clears any rung's selection that's no longer valid given
the rungs above it, and auto-fills any rung with exactly one possible
answer — replacing a prior one-shot, non-reactive auto-selection that
"could not react to a gender change, which is how Under 16 stayed
selected for a Male category" (`:369-371`).

## `hasSeats` empty state

(`:644-645, 772-790`) A judge with zero panel assignments (registered
but not yet staffed) sees an explanatory empty state rather than the
picker modal — comment (`:130-135`) notes a past bug where suppressing
a mounted `AnimatePresence` modal only starts its exit animation,
leaving an invisible-but-still-click-swallowing full-screen overlay
(verified in-browser at the time).

## Socket usage

Own connection (URL `apiConfig.getSocketUrl()`) purely for live running-order re-sort —
joins `scoring_${gender}_${ageGroup}_${competitionType}`, listens for
`performance_order_updated`, applies directly via
`indexPerformanceOrder` rather than refetching. See
[09-REALTIME.md](../09-REALTIME.md).

## `judgeCategoryOptions.js` — the category-picker's pure logic (239 lines)

Not a route; consumed only by this screen. Its own header (`:1-25`)
documents it as "the client half of
`Server/src/utils/data/judge-assignment.util.js`
(`assignmentCoversCategory`)" — applies the same three seat-coverage
rules the server uses, specifically to keep the picker from offering a
category the server would reject a slip for.

Exports: `COMPETITION_TYPES`, `GENDERS`, `idOf` (handles populated-doc
vs. bare-id ambiguity), `seatCoversCategory` (the core coverage
predicate, every field optional), `seatsForCategory`,
`competitionsForJudge`, `gendersForJudge`, `ageGroupsForJudge`
(gender-aware bracket ordering, legacy out-of-bracket seats appended
rather than hidden, `:141-144`), `competitionTypesForJudge`,
`apparatusOptionsForJudge` (the same three-tier authority documented
above).

**A subtle coverage rule worth knowing** (`:218-234`):
`apparatusOptionsForJudge` only narrows to seat-named apparatus when
**every** covering seat names one — a single category-wide
(`apparatus: null`) seat among several apparatus-specific ones causes
**all** apparatus to be offered, because the server's
`assignmentCoversCategory` treats that one seat as covering everything.
If a judge's apparatus picker is offering more than expected, check for
a mixed legacy/specific seat set before assuming it's a bug.

## Non-obvious behaviors

- The category picker fetches teams **while the picker is open**
  (`:465-475`) — a past bug gated the teams fetch on the picker being
  *closed*, which made the apparatus rung (derived partly from
  registered-athlete data) permanently unreachable on a fresh session.
- `canSequence = SEQUENCE_JUDGE_TYPES.includes(myJudgeType)` where
  `SEQUENCE_JUDGE_TYPES = ['Senior Judge', 'Scorer']` (`:39`) is a
  **client-side copy** of the server's own constant — only decides
  whether to show the button; the server independently enforces it.
  The same constant is duplicated verbatim in
  [judge-sequence.md](judge-sequence.md), with its own comment
  acknowledging the duplication.
- Empty apparatus selection is treated as "judge whatever's
  registered," never defaulted to Pole — this is where that default
  used to live (`:104-115`), the same fix documented for
  [judge-team-players.md](judge-team-players.md).

## Change guidance

- If a judge reports missing panels: check `getAssignments()` is
  actually being called live, not read from a cached login session.
- Never default `selectedApparatus` to Pole when empty — treat empty as
  "whatever the athlete is registered for," per the two documented past
  bugs this caused.

## Since the last pass (2026-10-21, `ff89ca5`)

- The header carries `AccountMenu` (My profile / Change password / Update
  email → `/judge/profile`). Only here — not on the scoring screens, so
  nothing new can take a judge off a slip. See [account-and-player-identity.md](account-and-player-identity.md).

## Since the last pass (2026-10-30, against `4201319`)

- A Competition II/III category lists the **finalists themselves** in running
  order (`data-testid="judge-finalists"`), each with a small team tag (plus
  their age group in the All-ages final); search covers players and teams.
- Age group labels come from `ageGroupMapping` ("Under 10", "All ages"); entry
  filters use `ageMatches`.

## Since the last pass (2026-11-03, judge home + view-only meets)

- **No seat → `JudgeHome.jsx`.** Where the old `!hasSeats` empty block was,
  the dashboard now returns `<JudgeHome />` (after every hook). It is the
  coach/player-style home: fixed `AppHeader`, `PageHeader` "Welcome back",
  an EmptyState with **Check for a panel** (live `getAssignments()`; seats →
  `/judge/select-level`, whose competition step re-scopes the token — no
  sign-out needed) and **Complete your profile** (only while certification /
  state / MFI no. are missing), a `Fact` row, Profile information, "What
  happens next", and a marking-insights strip only when `statsAPI.judge()`
  has published marks. `Fact`/`InfoRow` now live in `components/shell/Facts.jsx`
  (PlayerDashboard uses them too).
- **Routing:** `UnifiedLogin` sends a judge whose login response has
  `competitions: []` to `/judge/dashboard` (registration already did);
  `LevelSelectionScreen` redirects a judge with zero seats anywhere there too.
  Seated judges: unchanged (level → competition → category picker).
- **Masthead:** the seated dashboard uses the shared `AppHeader`, not
  `JudgeHeader`; the seat for the chosen category is a Tag under the name.
  Scoring / panel review / sequence / time keeper keep `JudgeHeader` (no
  Account menu there — nothing may take a judge off a slip).
- **Finished meet = view only** (`useCompetitionLock`): dashboard hides Set
  Sequence and the strip reads "Completed — view only"; `JudgeScoring` wraps
  the slip in `SlipReadOnly` (judgeShared) so DifficultyPicker, CheckRow,
  SelectAllRow and the mark inputs disable themselves (tabs still switch);
  `JudgePanelReview` drops Edit My Score / Sr edit / Final Submit;
  `JudgeSequence` disables drag and hides Save; team players, sequence and
  panel review show `CompetitionLockBanner`. The server already refuses all of
  these with 423. Tests: `JudgeDashboard.role.test.jsx`,
  `JudgeScoring.viewOnly.test.jsx`, `JudgeHome.test.jsx`, `PostLoginFlow.test.jsx`.

## Since the last pass (2026-11-11, against `f5465b4`)

- Names the meet being judged (name, place, level) under the judge's name,
  and always lists it in the Current Assignment strip.
- Routes team taps and the Scorer/Time Keeper popup from the **fetched**
  seats, and waits while they load.
- A team with no name no longer crashes the team search.

## Since the last pass (2026-12-22, against `decb4c0`)

- **Mark Absent** (`a5fdcff`): `markAbsent` on save-score (Senior Judge or admin; Scorer from `6319e65`; Judges 1-4 get 403) writes one row: every mark 0.00, time 0, no deductions, final 0, finalized, `Score.playerScores.isAbsent`. Later slips/Scorer/admin saves cannot change it; an athlete already final must be unlocked first. A whole-sheet unlock keeps absent rows final; the per-athlete "Unlock for judges" clears the absence. Absent athletes never qualify for a final.
- **Custom age groups** (`efc9a24`): `Competition.customAgeGroups` (name, age range on 31 Dec, Boys/Girls/both); every entry/score/seat/order/tie-break/final stores the stable `Custom…` key. One write path: `utils/data/custom-age-groups.util`; keys validated by `AGE_GROUP_PATTERN`; a group with entries cannot be removed; admins may switch groups but not define them. Web: rows on the competition form; pickers via `getFilteredAgeGroups`, labels via `ageGroupLabel`.
- **Finals and reopened teams** (`80f2927`, migration 018). Competition II is one "All ages" final per gender again: top 2 of every age group by the sum of all apparatus, no team cap (Comp III unchanged: top 10 per apparatus + age group, max 2 per team). `Competition.perAgeGroupFinals` keeps started per-age finals readable. Finals run player-wise: `PerformanceOrder.athleteOrder` is one flat order; `PUT /lots/players` without `teamId` re-sequences it; team orders are refused for II/III. `registeredTeams.paidEntries` records who paid (Razorpay verify, discount code, SA add-player, SA reopen stamps the squad); the fee skips paid players, and `POST /api/coaches/payments/resubmit` relocks with nothing new to pay. Edit My Score shows one edit fewer than allowed ("2 of 2"); kept marks show two decimals.
- **Comp II/III per-athlete lock** (`e66aa16`): the Scorer and Time Keeper get only the tapped finalist. The Scorer's Lock & Submit in II/III sets `playerScores.scorerLocked` on that row only; saves refuse writes to a locked row, published results count it as locked (`utils/scoring/published-score.util.js`), every admin unlock clears it. Comp I keeps the per-apparatus lock.
