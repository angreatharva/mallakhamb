---
doc: modules/public
covers:
  - src/services/public/**
  - src/controllers/public.controller.js
  - src/routes/public.routes.js
  - src/validators/public.validator.js
  - src/services/cache/**
read_when: "changing an unauthenticated read or its caching"
depends_on: [10-CACHING-AND-PERF, 04-DATA-MODEL]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

## Purpose

Unauthenticated (and a couple of misleadingly-named not-actually-public)
reads. Cache mechanics live in
[10-CACHING-AND-PERF.md](../10-CACHING-AND-PERF.md) — this doc covers the
public-read service itself plus feature flags, which share the directory
tree but not much else.

## `public.service.js` (`PublicService`)

Constructor deps: `competitionRepository`, `scoreRepository`, `adminService`
(optional), `tieBreakDrawRepository` (optional — without it every unbroken tie
just stays tied), `logger`.

| Method | Contract |
|---|---|
| `getPublicScores(competitionId, filters)` | `competitionId` **required** at both validator and service layer — an earlier version allowed it optional and dumped the entire unpaginated DB (19.5MB/1.4s on one fixture). Two-gate publish rule: a row must be `isFinalized===true` AND either whole-doc `isLocked` or its apparatus present in `lockedApparatus`. Strips `-createdBy -updatedBy` and per-row slip breakdowns (`stripSlipBreakdowns`). Ranks **server-side** (`rankPlayerRows(rows, type, { draws })`, with the category's recorded lucky draws from `tieBreakDrawRepository.findForStanding`) so tie-break logic stays in one place, never recomputed in the browser |
| `getPublicTeamChampionship(competitionId, {gender, ageGroup})` | Competition I team standing for one category. Built **on `getPublicScores`**, so a score counts toward a team only once it would show on the player board (Senior Judge final submit + Scorer lock both apply). Reads the meet's `maxTeamSize` and calls `team-championship.util.rankTeamChampionship` (best 3 / best 5 **per apparatus**, summed) — the same engine as the admin team rankings |
| `getPublicTeams(competitionId)` | No `competitionId` → `[]`, not an error. Only `isSubmittedRegistration` teams. Player fields hard-narrowed to `SUBMITTED_TEAM_PLAYER_FIELDS` at both the populate and the mapping layer — fixes a prior leak of `dateOfBirth` for (mostly minor) athletes |
| `getPublicCompetitions()` | Thin wrapper over `competitionRepository.findActive` |
| `getPublicRankings(competitionId, ageGroup)` | **Unreachable — no route mounts it.** Would call `adminService.getTeamRankings`/`getIndividualRankings` in parallel if it were wired up; confirms `adminService` really is injected here (per `bootstrap.js`), but its only live use today is this dead method |

`enrichPlayerScore` delegates to the shared util so the public feed and the
admin feed compute identical numbers — never a separate calculation.

## Route table — `/api/public`

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/competitions` | public | |
| GET | `/cop-rules` | public | `ETag` = sha1 of the payload, `Cache-Control: public, max-age=3600`, honors `If-None-Match` → 304 |
| GET | `/judges` | authenticate + `requireScoringAccess` | **Not actually public despite the path** — reuses `adminController.getJudges` |
| GET | `/submitted-teams` | authenticate + `requireScoringAccess` | **Not actually public** — reuses `adminController.getSubmittedTeams`, which is the real "which teams are in this category" definition (shared with the judge dashboard) — `publicService` does **not** call it |
| GET | `/teams` | public | `publicValidator.getPublicTeams()` — `competitionId` optional |
| GET | `/scores` | public | `publicValidator.getPublicScores()` — `competitionId` required |
| GET | `/team-championship` | public | `publicValidator.getPublicTeamChampionship()` — `competitionId`, `gender`, `ageGroup` all **required** (a standing is one category's; an unscoped request has no legitimate caller) |
| POST | `/save-score` | authenticate + `requireScoringAccess`, unlocked | The path the deployed judge client actually posts to — see [07-SCORING-ENGINE.md](../07-SCORING-ENGINE.md) |
| POST | `/payments/razorpay/webhook` | public, HMAC | See [09-PAYMENTS.md](../09-PAYMENTS.md) |

## Feature flags — removed 2026-09-23

`FeatureFlagService` (`src/services/feature-flags/`) was fully implemented
but had zero live callers anywhere in the app — `feature-flag.middleware.js`
(its only consumer) was deleted in the 2026-08 audit and nothing replaced
it. Rather than leave it wired into DI with no caller, the whole directory
was removed: the class, its DI registration
(`src/infrastructure/bootstrap.js`), and the now-unused
`getFeatureFlags()`/`features.flags`/`FEATURES_FLAGS` config surface
(`src/config/config-manager.js`) are all gone. See
[modules/feature-flags.md](feature-flags.md) and GOTCHAS.md. If a real need
for feature flags comes up again, this is a from-scratch rebuild, not a
revival.

## Change guidance

- A new public read: narrow the projection explicitly (follow
  `getPublicTeams`'s pattern of allow-listing fields at both the query and
  the mapping layer) — anonymous PII exposure has happened here before
  (CRIT-4).
- Don't route a new public endpoint's team-list logic through
  `publicService` if it needs to match the judge dashboard's definition of
  "which teams are in this category" — call `adminService.getSubmittedTeams`
  (or its repository-level `findSubmittedRegistrations`) directly instead,
  the way `/api/public/submitted-teams` already does.

## Since the last pass (2026-12-22, against `decb4c0`)

- **Finals per gender + age group** (`6fcbeab`, migration 017), later reversed for Competition II by `80f2927`. What stays: `Competition.allAgesFinals` flags meets whose All-ages final had already started, and judge-seat unique keys now include `competitionTypes`.
- **Custom age groups** (`efc9a24`): `Competition.customAgeGroups` (name, age range on 31 Dec, Boys/Girls/both); every entry/score/seat/order/tie-break/final stores the stable `Custom…` key. One write path: `utils/data/custom-age-groups.util`; keys validated by `AGE_GROUP_PATTERN`; a group with entries cannot be removed; admins may switch groups but not define them. Web: rows on the competition form; pickers via `getFilteredAgeGroups`, labels via `ageGroupLabel`.
- **Finals and reopened teams** (`80f2927`, migration 018). Competition II is one "All ages" final per gender again: top 2 of every age group by the sum of all apparatus, no team cap (Comp III unchanged: top 10 per apparatus + age group, max 2 per team). `Competition.perAgeGroupFinals` keeps started per-age finals readable. Finals run player-wise: `PerformanceOrder.athleteOrder` is one flat order; `PUT /lots/players` without `teamId` re-sequences it; team orders are refused for II/III. `registeredTeams.paidEntries` records who paid (Razorpay verify, discount code, SA add-player, SA reopen stamps the squad); the fee skips paid players, and `POST /api/coaches/payments/resubmit` relocks with nothing new to pay. Edit My Score shows one edit fewer than allowed ("2 of 2"); kept marks show two decimals.
- **Overall Team Championship** (`a18c46e`, `53e915e`, `3c01e63`): `GET /api/public/overall-team-championship?competitionId&gender`; engine `rankOverallTeamChampionship` built on `scoreTeam` (`utils/scoring/team-championship.util.js`). A slot = one age group × one Comp I apparatus of that gender; best 3 (4-player team) or best 5 (6-player) per slot, summed. Teams complete in every slot rank above short ones; "Provisional" while any entered athlete awaits a published score. Shown and ranked to two decimals. Web: `components/scores/OverallTeamChampionshipBoard.jsx`, new tab on PublicScores.
- **Absent breakdown** (`2610dbf`): marking absent writes a zero `scoreBreakdown`, and the three breakdown fallbacks (Web PerformancePanel, ResponsiveRankings, PlayerRankingBoard) ignore it for absent rows — the schema default gave Combination 1.60.
