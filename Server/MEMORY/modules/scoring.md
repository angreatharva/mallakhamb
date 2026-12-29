---
doc: modules/scoring
covers:
  - src/services/scoring/**
read_when: "changing score calculation/aggregation service internals"
depends_on: [07-SCORING-ENGINE]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

## Automatic finals: Competition I → II / III (2026-10-30)

Owner rules and decisions: `docs/archive/qualification-plan.md`. As built:

- **Engine (pure):** `utils/scoring/qualification.util.js`. `apparatusFinal` (III:
  top 10 by Comp I rank, at most 2 per team; a tie across the cut →
  `waiting_draw`) and `allRoundAgeGroup` (II: top 10 per age group, max 2 per team, by the SUM over
  the gender's apparatus, ties by summed base → avg4 → avg4+Chief → the final's
  own `drawOrders`). No minimum score.
- **Service:** `services/scoring/qualification.service.js`.
  `onCompetitionOneChange(competition, gender, ageGroup)` is called from
  `scoringService._afterScoreChange` (every save / lock / unlock path, incl.
  `submitScore`, age-group lock/unlock) and from `tieBreakDrawService._afterDraw`.
  It reads PUBLISHED Comp I rows (`publishedPlayerScores`), waits until every
  submitted team entered on that apparatus has locked, ranks with
  `calculateIndividualRankings` + recorded draws, stores `Qualification` docs
  (III: per gender × age group × apparatus; II: per gender, ageGroup `AllAges`,
  with `slices` per age group) and `_syncEntries` writes
  `entry.apparatus.competition_2/3`. A Comp II/III score → `markStarted` (per
  apparatus for III) freezes the final; later Comp I changes only set
  `staleSince`. Withdraw → next in rank. Emails via
  `otpService.notifyCoachOfQualifiers`. Meets with `legacyFinals` (migration 016)
  are ignored; coach / Super Admin squad writes can no longer set II/III keys.
- **"All ages":** `config/cop-rules ALL_AGES = 'AllAges'`, `CATEGORY_AGE_GROUPS`
  on Score / Judge / PerformanceOrder / TieBreakDraw / startedAgeGroups and the
  category validators. `utils/data/category.util` (`ageMatches`,
  `entryInCompetition`, `categoryAgeGroups`) is applied in
  `findSubmittedRegistrations`, `getSubmittedTeams` (finals show only their
  qualifiers), the running order and the judges' summary.
- **Finalize gate (owner, 2026-10-30):** the engine computes lists, but
  `_syncEntries` writes ONLY finalized finals and coaches are emailed only on
  finalize. `finalize` recomputes then refuses (`NOT_READY` + `blockers`) unless
  Comp I is fully locked, no tie waits, no stale warning; `finalizeAll` does every
  ready final and reports the rest. A finalized list never changes (a later Comp I
  change only sets `staleSince`); `reopen` is Super Admin only and refused once
  the final has a score. Public/coach/player read finalized finals only.
- **API:** `/api/admin/finals` (+ `/superadmin/finals?competitionId=`) list,
  recompute, withdraw, reinstate, draw, finalize-all, `:id/finalize`
  (+ Super Admin `:id/reopen`); `/api/coaches/finals`,
  `/api/players/finals`, `/api/public/finals`.
- **Web:** Finals tab (`pages/admin/AdminFinals.jsx`), All ages in the Judges /
  Lots / Scores pickers (`useAgeGroups` `withAllAges`, `typesForAgeGroup`),
  player-first finalists list on the judge dashboard, coach / player
  `QualifiedFinals`, public Finals view.
- **Seed chain:** meets.json gives each meet `competitionTypes` (rotating
  I+II+III, I+II, I+III, I). setupApi/setupAll: `scores --stage=one` →
  `results one` → corrections → `finals` (finalize-all + rule checks + reopen) →
  `finals-panels` (Competition II seated after Finalize) → `finals-scores` → `results finals`. setupUi: score-all SCORE_STAGE=one →
  finalize-finals.spec → SCORE_STAGE=finals. `scripts/lib/panel-plan#panelsForType` (every type per age group);
  Competition II is seated after `finals` (`seatPanels.js --finals`, step
  `finals-panels`, own or relief judges via `finalsPanelSeats`); seatPanels,
  seedScores, seedCompetitionDay (`checkFinals`) and verifySeed use it.

The full scoring-engine narrative (COP rules, calculation math, ranking,
tie-breaks, the `saveScores` write pipeline, the socket path, judge
services) lives in [07-SCORING-ENGINE.md](../07-SCORING-ENGINE.md) — this is
a pointer entry so `services/scoring/` has its own module doc per the
directory-per-module convention; read that doc, not this one, for anything
substantive.

## Files

| File | Size | Role |
|---|---|---|
| `src/services/scoring/scoring.service.js` | 1785 lines | Score CRUD, aggregation/ranking (individual feeds rank with recorded lucky draws; team rankings use `rankTeamChampionship`), lock/unlock/recalculate, `saveScores` — the highest-stakes method in the codebase |
| `src/services/scoring/calculation.service.js` | 306 lines | The arithmetic orchestrator — `calculateFinalScore`, `calculateRankings`, `calculateTimeDeduction` (under 60 s or over 90 s), `calculateCompletePlayerScore`, `getIndividualRankingsWithTieBreaker` |
| `src/services/scoring/tie-break-draw.service.js` | 154 lines | Records / clears the result of a physical lucky draw (COP 1.12.4); refuses anything that isn't exactly one tie group currently awaiting a draw |
| `src/services/scoring/README.md` | — | Existing doc — **contains several stale/fabricated claims**, see [07-SCORING-ENGINE.md](../07-SCORING-ENGINE.md#open-questions) and GOTCHAS.md |

## One fact worth repeating here

`scoring.service.js`'s `saveScores` is not decomposed the way its own
README implies (separate `validateScoreData`/`validatePlayerScores`-as-
simple-methods framing) — the merge/retry/lock logic is one large,
carefully-commented method. Read [07-SCORING-ENGINE.md](../07-SCORING-ENGINE.md)'s
full trace before changing it.

## Since the last pass (2026-10-30, against `4201319`)

The automatic-finals section above is current, including the Finalize gate.
Tests: `tests/integration/qualification-service.test.js`.

## Since the last pass (2026-11-11, against `f5465b4`)

- `saveScores`: panel size from the seats (`utils/scoring/seated-panel.util.js`).
  A Scorer save takes only Time and Other Deduction. Single-slip submits need
  Execution of at least 0.10. Each slip has 3 edits (`editCount`, 422 after
  that). The Senior Judge override is removed. The panel's Senior Judge may
  reset a used-up seat (own included) on one athlete: `restoreSlipEditsAsSenior`,
  `PUT /api/judge/scores/:scoreId/players/:playerId/restore-edits` (2026-11-23).
- Unlock per athlete or per sheet, and restore edits: see
  [05-API-SURFACE.md](../05-API-SURFACE.md).
- An admin's locked save finalizes every athlete with marks (it republishes).
- `judge-slip.util`: the slot rule and `difficultyClassMax` come from
  `config/cop-rules.js`.
- Owner score corrections: [modules/superadmin-corrections.md](superadmin-corrections.md).

## Since the last pass (2026-12-22, against `decb4c0`)

- **Participation certificates** (`3e84f52`): models `CertificateTemplate/Meet/Issue/Email`; upload → one-page PDF with fields detected from the text layer; one certificate per (meet, player) once a non-absent score is public, data from the ENTRY, frozen; reconciler + debounced nudge on score writes + 5-min heartbeat; pdf-lib rendering, ZIP ≤ 200; public `/api/public/certificates` + QR; Email coaches desk on the email ledger; `CERTIFICATES_MODE live|dry-run|off`. See [modules/certificates.md](certificates.md).
- **Judge marks never wiped; exact tolerance** (`2dd751e`, F1–F6): Edit My Score never opens a blank slip when the panel read fails; Final Submit locks the server-held marks and is refused while a seated judge has no mark; a gap exactly equal to the tolerance is within it (compared in thousandths, both stacks); a slip must total the sum of its marks, 0–10, no negative marks or fractional counts; re-sending the same slip does not use an edit.
- **No time deduction under 60 s** (`e38b7ec`, user rule 2026-12-12): only over 90 s is deducted. One rule function per stack (`getTimeDeductionForTime` server, `calculateTimeDeduction` web); Scorer sheet, admin scoring, Time Keeper note and stopwatch red state follow it. `scripts/fixUnder60TimeDeduction.js` repairs old rows (dry run by default; `--apply` needs a meet and a backup file; writes by `_id`).
- **Comp II/III per-athlete lock** (`e66aa16`): the Scorer and Time Keeper get only the tapped finalist. The Scorer's Lock & Submit in II/III sets `playerScores.scorerLocked` on that row only; saves refuse writes to a locked row, published results count it as locked (`utils/scoring/published-score.util.js`), every admin unlock clears it. Comp I keeps the per-apparatus lock.
- **Absent breakdown** (`2610dbf`): marking absent writes a zero `scoreBreakdown`, and the three breakdown fallbacks (Web PerformancePanel, ResponsiveRankings, PlayerRankingBoard) ignore it for absent rows — the schema default gave Combination 1.60.
