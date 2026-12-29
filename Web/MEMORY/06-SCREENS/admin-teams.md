---
doc: 06-SCREENS/admin-teams
covers:
  - src/pages/admin/AdminTeams.jsx
read_when: "changing the team browser/viewer screen"
depends_on: [08-API-INTEGRATION]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

## What it is

`src/pages/admin/AdminTeams.jsx` — 317 lines, ~18KB. A real top-level
route at `/admin/teams`, also reused as the `dashboard/teams` tab for
superadmin. Browse/search submitted teams for a gender+age-group
category and view read-only team/player detail in a modal (`TeamModal`,
`:80-158`). **No create/edit/delete of teams from this screen** — purely
a viewer.

## Data fetching

`fetchTeams()` on gender+ageGroup selection (`api.getAllTeams(params)`,
`:213`), `fetchTeamDetails(teamId)` on row click
(`api.getTeamDetails(teamId, params)`, `:237`) — reuses the currently-
applied gender/ageGroup filters for consistency (`:229`).

## Non-obvious behaviors

- **Shallowest filter ladder of any admin screen surveyed**: only
  gender → age group (2 rungs) — no competition-type or apparatus rung
  at all.
- **`filteredTeams` search matches `team.team?.name || team.name`**
  (`:255`) — defensive dual-shape handling because `getAllTeams` and
  `getTeamDetails` return teams nested differently (`{team: {...}}` vs
  flat) depending on the caller; `TeamModal` reads the same dual shape
  (`:94`).
- **`toast.success('Loaded N teams')` fires on every successful fetch**
  (`:218`) — a persistent, non-error toast on every filter change,
  unlike sibling admin screens which stay silent on success.

## Change guidance

- If adding a new field to the team detail view: check both response
  shapes (`{team: {...}}` and flat) before assuming one — `getAllTeams`
  and `getTeamDetails` don't agree.

## Since the last pass (2026-10-18)

- Restyled in the 2026-10 "prime-time" design-language pass (shared `ui/` primitives,
  tokens, no colour literals); behaviour otherwise unchanged. Line numbers (`:NNN`)
  above predate it and are approximate — search by the named function.

## Since the last pass (2026-11-11, against `f5465b4`)

- Search above the team list.

## Since the last pass (2026-12-22, against `decb4c0`)

- **Entries Excel, lots ZIP, late lots** (`5d3877d`): SA Teams tab "Download entries (Excel)" (one row per paid team; `services/export/entries-lots-export.service.js`); Lots page "Download all lots (ZIP)" (Admin + SA, one sheet per type/gender/age group, Team Lot | Team). A team or athlete added after a draw gets the next lots after the highest drawn, in arrival order — derived on every read in `performance-order.service`, so Lots page, judges and ZIP agree; a redraw renumbers.
- **Invite-only meets** (`221eddb`): State, National and International meets accept a coach only if invited (`Competition.invitedCoaches`, `utils/competition/coach-invite.util.js`) or already entered; both registration endpoints 403 otherwise, and the coach paper form follows; the walk-in desk is exempt. `GET/PUT /api/admin/invited-coaches` and `/api/superadmin/invited-coaches?competitionId`. Web: `components/admin/InvitedCoachesPanel.jsx` on the Teams tab.
