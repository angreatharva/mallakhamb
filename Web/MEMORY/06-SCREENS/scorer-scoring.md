---
doc: 06-SCREENS/scorer-scoring
covers:
  - src/pages/judge/ScorerScoring.jsx
  - src/pages/judge/scorerRows.js
read_when: "changing the Scorer's time/deduction sheet"
depends_on: [SHARED-CONTRACTS, 11-SCORING-CLIENT, 09-REALTIME]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

## Disambiguation — two similarly-named files, not one

`src/pages/judge/scorerRows.js` (`buildScorerRows`) is a **separate**
module from `src/components/scores/scoreRows.js`
(`rowsFromPublicScores`/`rowsFromIndividualScores`/`sortByRank`/
`filterRows`, documented in
[07-COMPONENTS.md](../07-COMPONENTS.md#scores)). Different purpose:
`scorerRows.js` builds **editable input rows** for this screen;
`components/scores/scoreRows.js` transforms **finalized results** for
display elsewhere. `scorerRows.js` was extracted specifically so the
apparatus-narrowing logic could be unit-tested without mounting the
screen or its socket (`scorerRows.test.js` exists alongside it).

## Not itself route-mapped — chosen at render time by judge type

`ScorerScoring.jsx` (~877 lines) has no entry in `routes/index.jsx` or
`lazy-pages.js`. The single route `/judge/scoring` renders
`JudgeScoring.jsx`, whose bottom section (`:1056`) is a small
dispatcher — a component also named `JudgeScoring` — that picks
`TimeKeeperScoring`, `ScorerScoring` or `JudgeSlip`. The navigation state's
`isScorer` / `isTimeKeeper` (the dashboard's per-category answer, including
the role chosen by someone seated as **both** Scorer and Time Keeper) wins;
the stored `judge_user.judgeType` covers a refresh. Full rule in
[judge-scoring.md](judge-scoring.md). A comment (`:1078`) explains this
dispatcher exists to avoid a hook-order violation (the same class of
bug HIGH-W1 fixed elsewhere) — `judge_user` is read fresh on every
render, not memoized, so a mid-session storage eviction can't leave the
two branches with different hook call sequences on one component
instance.

## What it is

The Scorer's own sheet — distinct from the Judge's COP slip. Records
per-athlete **time**, a mirrored read-only view of the panel's judge
marks (fed live via socket), a computed time deduction, plus three
sheet-level fields: Time Keeper name, Scorer name, Remarks. It does
**not** enter judge marks — it's a time-keeping/administrative sheet
that also displays live incoming scores and locks the entry once
complete. Session data (`selectedTeam`, `selectedCompetitionType`,
`gender`, `ageGroup`, `apparatus`) arrives via `location.state` from
`JudgeDashboard` and is persisted to
`sessionStorage['scorer_scoring_active_session']` (`:33-47`) so a
reload doesn't lose it.

## Data fetching and socket

`fetchScoringData` (`:238-310`) fetches the judges panel
(`scorerAPI.getJudges`, apparatus-scoped), the age-group-started
summary, and builds rows via `buildScorerRows`. `scorerAPI =
createAdminAPI('/judge')` (`:16`) — reuses the admin API factory scoped
to `/judge`. `loadExistingScores` (`:141-235`) hydrates any
previously-saved draft/locked state via `scorerAPI.getTeamScores`.

Opens its own socket connection (URL from `apiConfig.getSocketUrl()`, which
strips only the **trailing** `/api` — the old `replace('/api','')` broke on an
`api.` host; fixed 2026-10-15) to room
`scoring_${gender}_${ageGroup}_${competitionType}`, listening for
`score_updated` (live-fills judge mark cells as judges submit),
`scores_saved_notification` (triggers `rereadSheet`, which also runs on every
re-connect, every 10 s and when the tab becomes visible; quiet, and a failed
re-read keeps the marks on screen) and **`time_recorded`**
(the Time Keeper's stopped time — `applyRecordedTime` fills that row's Time
field as if typed, fills an empty Time Keeper name, toasts it; times arriving
while the sheet loads are queued in `pendingTimesRef` and applied after) — see
[09-REALTIME.md](../09-REALTIME.md) and
[time-keeper-scoring.md](time-keeper-scoring.md).

## Non-obvious behaviors

- **Apparatus is the Scorer's seat, not the squad's — a real past bug.**
  `JudgeDashboard` always passed `apparatus: selectedApparatus` in nav
  state, but this file used to destructure only 4 of 5 fields, silently
  dropping it — the sheet then listed every apparatus an athlete was
  entered for instead of just the one the seated panel covers
  (`:49-62`). `buildScorerRows` narrows to `apparatusKey(apparatus)`
  when set; older sessions without it fall back to unnarrowed behavior.
- **Two independent lock reasons, two banners.** `isLocked` (this entry
  saved+locked) vs. `competitionLocked` (via `useCompetitionLock()`, the
  whole meet closed) — `readOnly` is their union (`:75-84`), but each
  renders its **own** banner (`:701-713`) so the Scorer knows which
  applies.
- **Per-apparatus lock tracking, not per-document**:
  `scoreMetadata.lockedApparatus` (array, `:168-190, 576-584`) tracks
  which apparatus panels have individually finished, because one score
  document holds all three apparatus — reading the whole-sheet
  `isLocked` alone would incorrectly lock/unlock unrelated apparatus
  panels. Repeated after save (`:576-584`) because the server's
  `responseLocked` flag stays false for a Scorer's apparatus-scoped
  lock.
- **Time deduction auto-computed** from the time field via
  `getTimeDeductionForTime(seconds)` (from `copRules.js`): the same tier
  table applied to seconds short of 60 OR over 90 (under-time added
  2026-09-26) —
  see [SHARED-CONTRACTS.md](../SHARED-CONTRACTS.md) for the shared
  tier schedule this reads from.
- **4-judge panel drawn as five columns** via `mirrorChiefSeat`
  (`:396-420`) — same rule as elsewhere: `judges.length` (not the
  mirrored array's length) is what must be passed to
  `calculateAverageMarks`.
- **Session strip**: the scoring-session details sit in one compact strip
  above the sheet (2026-09-27).
- **Save outcome (draft vs. lock) is derived, not a toggle**:
  `handleSaveScores` (`:460-515`) requires Time Keeper/Scorer names and
  every player having a time, then computes `shouldLock =
  allPlayersScored` (every row has both a positive judge mark AND a
  time) — this decides whether the confirm dialog says "Lock & Submit"
  (irreversible, danger variant) or "Save Draft". Submission happens in
  `handleConfirmSave` (`:517-607`) via `scorerAPI.saveScores`.
- **Scorer also sets the running order** via a "Set Sequence" button
  (`:676-689`) navigating to `/judge/sequence` — Scorer and Senior Judge
  are both authorized for that screen server-side.

## Change guidance

- If apparatus filtering on this sheet ever regresses: check the
  5-field destructure of `location.state` first — this is exactly the
  bug class that shipped before.
- Don't read `scoreMetadata.isLocked` alone to decide whether a
  specific apparatus panel is locked — check `lockedApparatus` for that
  apparatus.

## Since the last pass (2026-11-11, against `f5465b4`)

- The Scorer can edit only **Time and Other Deduction** (0–10.00, two
  decimals). Judges' marks and the time deduction are view-only. These are
  opt-in props on the shared score table, so the admin sheet is unchanged.
- A per-athlete lock (Time plus Other Deduction) is stored in localStorage
  and survives Time Keeper readings and reloads. A second tap unlocks.
  Unsaved values are kept too.
- A tolerance popup (the Senior Judge's dialog, worded for the Scorer) and a
  strip to re-open it. It waits for every mark and for D/C agreement.
- "Waiting for marks" replaces the average and final until the panel is
  complete.
- Rows follow the live running order (`useRunningOrder`).
- **Lock & Submit waits for the Senior Judge** (user rule 2026-11-11, after
  `f5465b4`). `athletesAwaitingSeniorJudge(players, scores)` in
  `scorerRows.js` lists the athletes whose Senior Judge mark is missing or 0.
  While any are listed, the button reads **Save Draft** with a note naming
  them, and the confirm dialog is the draft dialog. The server refuses the
  same lock (Server `07-SCORING-ENGINE`).

## Since the last pass (2026-12-22, against `decb4c0`)

- **Mark Absent** (`a5fdcff`): `markAbsent` on save-score (Senior Judge or admin; Scorer from `6319e65`; Judges 1-4 get 403) writes one row: every mark 0.00, time 0, no deductions, final 0, finalized, `Score.playerScores.isAbsent`. Later slips/Scorer/admin saves cannot change it; an athlete already final must be unlocked first. A whole-sheet unlock keeps absent rows final; the per-athlete "Unlock for judges" clears the absence. Absent athletes never qualify for a final.
- **Scorer Mark Absent** (`6319e65`): the Scorer can mark absent too (same effect as the Senior Judge); a button per athlete while the Senior Judge has no mark; an absent row reads 0.00 and does not hold Lock & Submit.
- **Originality popup** (`f0ac384`): when a judge awards the Originality bonus the other side of the panel is told first (Senior Judge about panel awards, panel judges about the Senior's, the Scorer about all), each with a summary strip that reopens it. Order: Originality → mismatch → tolerance; never blocks Final Submit / Lock & Submit. A saved slip's Originality reads stored `bonusScore`.
- **No time deduction under 60 s** (`e38b7ec`, user rule 2026-12-12): only over 90 s is deducted. One rule function per stack (`getTimeDeductionForTime` server, `calculateTimeDeduction` web); Scorer sheet, admin scoring, Time Keeper note and stopwatch red state follow it. `scripts/fixUnder60TimeDeduction.js` repairs old rows (dry run by default; `--apply` needs a meet and a backup file; writes by `_id`).
- **Time Keeper pauses** (`8bfee13`): the stopwatch sends pause count + paused seconds with the time; the socket handler checks they are whole numbers and relays them; the Scorer row shows an amber 'Paused x2 - 7 s' tag. Not saved.
- **Comp II/III per-athlete lock** (`e66aa16`): the Scorer and Time Keeper get only the tapped finalist. The Scorer's Lock & Submit in II/III sets `playerScores.scorerLocked` on that row only; saves refuse writes to a locked row, published results count it as locked (`utils/scoring/published-score.util.js`), every admin unlock clears it. Comp I keeps the per-apparatus lock.
