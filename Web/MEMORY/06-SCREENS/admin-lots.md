---
doc: 06-SCREENS/admin-lots
covers:
  - src/pages/admin/AdminLots.jsx
read_when: "changing running-order/lot-drawing UI, or debugging a dropped drag reorder"
depends_on: [07-COMPONENTS, 11-SCORING-CLIENT, 09-REALTIME]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

## What it is

`src/pages/admin/AdminLots.jsx` — 405 lines, ~19KB. Mounted at the
`dashboard/lots` tab. Running order / lot-drawing screen. Uses
`SortableList` from
[07-COMPONENTS.md](../07-COMPONENTS.md#orderingsortablelistjsx) for
both team-level and (nested, per-team) athlete-level drag reordering
(`:327, 362`).

## Drag-to-commit flow

Confirmed from `SortableList.jsx`: framer-motion's `Reorder.Group`
fires `onReorder` continuously on every pointer move — `AdminLots`
wires this straight to **local state only** (`setTeamsTracked`/
`handlePlayersReorder`, no network call per move). Only on pointer-up
does `onCommit` fire, wired to `persistTeamOrder(teamsRef.current)` /
`persistPlayerOrder(teamId, currentPlayersOf(teamId))` — the actual
REST write (`lotsAPI.setTeamOrder`/`setPlayerOrder`, see
[08-API-INTEGRATION.md](../08-API-INTEGRATION.md)). **One HTTP write per
completed drag, not per pixel.**

**`teamsRef`** (`:94-107`) is a ref mirror of `teams` state, read inside
`onCommit`/`persistTeamOrder` instead of the state variable —
deliberately, because framer-motion's drag-end can fire in the same
tick as the last `onReorder`, before React re-renders and rebuilds the
closure. Reading `teams` there could persist the second-to-last
arrangement and silently drop the final move (`:94-102`).

## Two distinct actions — deliberately kept separate

Per `:58-74`: **"Draw Lots"** (`handleDrawLots` →
`lotsAPI.drawLots`) randomizes order server-side and stamps `lotNo` —
admin-only, the official draw, confirmed via a `ConfirmDialog` worded
differently for first draw vs. redraw (`:237-243`). **Dragging**
(`persistTeamOrder`/`persistPlayerOrder`) only rewrites running order,
leaving previously-drawn `lotNo` untouched — a team moved by drag still
displays the lot number it originally drew (`LotBadge` shows the
`lotNo` badge but tooltips the *current* running position, `:42-56`).

**Every save broadcasts to the panel's judges over Socket.IO** so
running-order changes appear live on judge tablets (`:72-73`) — this
screen itself holds no socket connection; the server emits
`performance_order_updated` as a side effect of the REST write. See
[09-REALTIME.md](../09-REALTIME.md).

## Non-obvious behaviors

- **On save failure, the screen re-fetches the server's actual order**
  (`fetchRoster()`) rather than keeping the optimistic local reorder
  (`:184-188, 205-207`) — deliberate anti-desync measure: "leaving this
  screen showing the new [rejected] one is how two people end up
  disagreeing about who performs next."
- **Filters use a 4-rung ladder** (competition → gender → age group →
  competition type) with **no apparatus rung** — unlike AdminJudges/
  AdminScores/AdminScoring, lots/running-order is drawn once per
  category, not per apparatus panel.

## Change guidance

- If a drag reorder is silently losing the final move: check
  `teamsRef` vs `teams` state usage first — reading state instead of
  the ref inside `onCommit` is the exact bug class this pattern exists
  to prevent.
- Don't let "Draw Lots" and drag-reorder share a code path — they
  intentionally touch different fields (`lotNo` vs running position).

## Since the last pass (2026-10-18)

- **The meet decides the options** (2026-10-12): age groups come from the
  chosen meet (`useAgeGroups(gender, superadmin ? activeCompetition : null)`,
  as on the Scores tab), and the competition-type dropdown offers only the
  types that meet runs (`activeCompetition.competitionTypes`). A Competition-I-
  only meet used to offer II and III as well, each an empty category to draw.
  A type the newly chosen meet doesn't run is cleared from the selection.
- Line numbers (`:NNN`) above predate the 2026-10 restyle and are
  approximate — search by the named function.

## Since the last pass (2026-11-11, against `f5465b4`)

- Search above the running-order lists (drag pauses while it is active).

## Since the last pass (2026-12-22, against `decb4c0`)

- **Custom age groups** (`efc9a24`): `Competition.customAgeGroups` (name, age range on 31 Dec, Boys/Girls/both); every entry/score/seat/order/tie-break/final stores the stable `Custom…` key. One write path: `utils/data/custom-age-groups.util`; keys validated by `AGE_GROUP_PATTERN`; a group with entries cannot be removed; admins may switch groups but not define them. Web: rows on the competition form; pickers via `getFilteredAgeGroups`, labels via `ageGroupLabel`.
- **Finals and reopened teams** (`80f2927`, migration 018). Competition II is one "All ages" final per gender again: top 2 of every age group by the sum of all apparatus, no team cap (Comp III unchanged: top 10 per apparatus + age group, max 2 per team). `Competition.perAgeGroupFinals` keeps started per-age finals readable. Finals run player-wise: `PerformanceOrder.athleteOrder` is one flat order; `PUT /lots/players` without `teamId` re-sequences it; team orders are refused for II/III. `registeredTeams.paidEntries` records who paid (Razorpay verify, discount code, SA add-player, SA reopen stamps the squad); the fee skips paid players, and `POST /api/coaches/payments/resubmit` relocks with nothing new to pay. Edit My Score shows one edit fewer than allowed ("2 of 2"); kept marks show two decimals.
- **Entries Excel, lots ZIP, late lots** (`5d3877d`): SA Teams tab "Download entries (Excel)" (one row per paid team; `services/export/entries-lots-export.service.js`); Lots page "Download all lots (ZIP)" (Admin + SA, one sheet per type/gender/age group, Team Lot | Team). A team or athlete added after a draw gets the next lots after the highest drawn, in arrival order — derived on every read in `performance-order.service`, so Lots page, judges and ZIP agree; a redraw renumbers.
