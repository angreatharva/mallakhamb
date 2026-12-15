# Walk-in Desk: register teams from one Excel sheet

Status: **BUILT 2026-12-16** (plan rev 3 approved; Q-A each team pays separately, Q-B other teams still import). Code: `services/walk-in/excel.service.js` (MKXL2 parser + report), `walk-in.service.js` (`previewExcel`, `startExcel`), routes `POST /api/desk/excel/{preview,start,report}`, `Web/src/pages/desk/DeskExcelImport.jsx`. Tests: `Server/tests/integration/walk-in-excel-bulk.test.js`.
Applies to: Super Admin → Walk-in (`/superadmin/dashboard/desk`) and Admin → Walk-in on the meets an Admin is assigned to (same `/api/desk` routes).

### Owner decisions (2026-12-16)

| # | Decision | Where |
|---|---|---|
| O1 | **Passwords come from the sheet**: a Coach Password column and a Player Password column. | §6 |
| O2 | **Coach Phone, Gender and Apparatus are columns** in the sheet. | §4.1 |
| O3 | **Preview before anything is created.** | §9.1 |
| O4 | **Uploading the same sheet again is never an error.** Rows already registered and entered show **Already mapped** and are accepted. Only the rows not yet mapped are registered. Red only for a **critical mismatch**. | §5.3–5.4 |
| Q1 | **Several teams in one sheet.** Each team gets its own form, payment and slip. | §4.5, §9 |
| Q2 | An existing coach's password in the sheet is **ignored**. The sheet only fills a *missing* default player password or phone. | §6 |
| Q3 | Already-mapped player with a different age group or apparatus: **kept as entered**, with a note. | §5.4 |
| Q4 | **One summary email per coach** with that team's Player IDs. Per-player mails are suppressed. | §9.3 |
| Q5 | Player Name: **first word = first name, the rest = last name**. Editable in review. | §4.3 |
| Q6 | **Super Admin and Admins** (Admins on their assigned meets only). | §9.1 |
| Q7 | Sheet team name differs from the coach's team: **use the coach's team** and show a note. It is never renamed and no second team is created. | §5.2 |

## 1. Goal

For the competition the desk has selected, the owner uploads one sheet that may hold several teams:

| # | Team Name | Coach Name | Coach Email | Coach Phone | Coach Password | Player Password | Player Name | Date of Birth | Gender | Age Group | Apparatus |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | SGAM | Rajesh Amrale | rajesh.amrale@gmail.com | 9876543210 | •••• | •••• | Atharva Angre | 08/09/2002 | Male | | Pole, Hanging |
| 2 | SGAM | Rajesh Amrale | rajesh.amrale@gmail.com | 9876543210 | •••• | •••• | Mayur Pashte | 28/11/2002 | Male | | Pole |
| 3 | SSA | Sunil Kale | sunil.kale@gmail.com | 9822012345 | •••• | •••• | Riya Kale | 14/03/2012 | Female | | Pole, Rope |

The desk previews it, and after one Confirm it does the following **for each team**:

1. **Coach.** It registers the coach if no account exists. If one exists, it reuses it (no duplicate) and enters the coach in this meet.
2. **Team.** It reuses the coach's team, or creates it.
3. **Players.** It leaves already-mapped players as they are. Everyone else is registered, or linked to their existing Player ID, and added to that team's squad for this meet.

Then each team goes through the existing Review → Submit → Payment → Slip steps, one team at a time, from a **Teams from this sheet** list.

## 2. What already exists (reused, not rebuilt)

| Need | Where |
|---|---|
| `.xlsx` reading, date cells or DD/MM text, empty age group → COP minimum | `services/walk-in/excel.service.js`, `utils/walk-in/excel-layout.util.js`, `walk-in.service#importExcel` |
| Find a coach by email; create a coach with typed passwords (encrypted default player password) | `walk-in.service#findCoach`, `#createCoach` |
| Reuse or create the coach's team | `#ensureTeam` (`_teamOf` = the coach's active team) |
| Enter the meet; invite-only meets let the desk in | `#openDraft` → `registerTeamForCompetition(..., { byDesk: true })`, `coach-invite.util` |
| One form (draft) per coach + meet, resumed on return | `#openDraft` |
| Submitted or paid team → Unlock, `paidEntries` kept | `#unlockTeam`, `team-reopen.service` |
| One child, one Player ID; team final per level | `_matchesFor`, `_resolveMatch`, `playerTeamService.ensureForEntry` |
| Every row rule (names, DOB, COP age, custom groups, apparatus offered, squad cap, consent) | `#_check` |
| Resumable create + enter, submit lock | `#submit` |
| Only new players pay, per-player late fee, ₹0 resubmit, discount, Razorpay, slip | pay routes, `_feeBreakdown`, `#slip` |
| End-date lock, admin scope | `_meetFor` |

**This plan adds:**

- A reader for the flat multi-team sheet, password columns included.
- A preview that writes nothing.
- A Confirm that creates or reuses each team's coach, team and form.
- An "Already mapped" pass with a critical-only error rule.
- A "Teams from this sheet" list.
- One summary email per coach.

## 3. Approach: extend the existing Excel path, no new mode

On the Coach step, "Fill from Excel" becomes **"Import teams from Excel"**:

1. Upload.
2. **Preview** (saves nothing).
3. **Confirm**: creates or reuses each coach, team, meet entry and form.
4. **Teams from this sheet** list. Each team opens the **existing** Players review → Submit → Payment → Slip.

There is still one review, one submit, one payment path, and one place for every rule (`_check`).

The Players-step Excel tab (one coach already chosen on the desk) still accepts the sheet. It takes only the rows whose Coach Email is that coach and says how many rows belong to other teams ("12 rows for 2 other teams: use Import teams from Excel").

## 4. The sheet

### 4.1 Columns

Columns are found **by header name**. Case, spaces and punctuation are ignored, and the aliases below are accepted. Column order does not matter, and extra columns are ignored. The downloadable template **MKXL2** is this single sheet, with drop-downs for Gender, Age Group and Apparatus, and a "Read me" sheet. The old two-sheet MKXL1 is still read (one team).

| Column | Required | Aliases | Reading |
|---|---|---|---|
| `#` | no | `No`, `Sr No`, `S.No` | Not data. Shown in the preview and report next to the Excel row ("row 14 · #13"). |
| Team Name | **yes** | `Team` | Trimmed, spaces collapsed |
| Coach Name | **yes** | `Coach` | First word → first name, the rest → last name |
| Coach Email | **yes** | `Email` | Lower-cased, valid email. **This groups rows into teams** (§4.5). |
| Coach Phone | **yes** | `Phone`, `Mobile` | Existing phone rule (`common.validator#phone`). This is the players' guardian contact. |
| Coach Password | **yes for a new coach** | `Password` | The coach's sign-in password. Existing rule: 8+ characters, upper case, lower case, a digit (§6). |
| Player Password | **yes for a new coach** (or a coach with none set) | `Player Default Password` | The coach's default password for the players they register. Same rule (§6). |
| Player Name | **yes** | `Player`, `Name` | §4.3 |
| Date of Birth | **yes** | `DOB`, `Birth Date` | §4.2 |
| Gender | **yes** | `Sex`, `Boy/Girl` | Male / Female / M / F / Boy / Girl |
| Age Group | no | `Group` | Blank → the youngest group the player fits (COP 1.8.3.2, 31 Dec of the meet's start year). If filled: a group the meet runs and the player may enter (playing up is allowed). Accepts "Under 12", "U12" and custom labels. |
| Apparatus | **yes** | `Apparatus`, or Yes/No columns `Pole` / `Rope` / `Hanging` | A list ("Pole, Rope"). Each must be offered by the meet for that gender (Hanging is boys only). |

### 4.2 Dates (DD/MM/YYYY)

- **Text cells** (`08/09/2002`, `08-09-2002`, `08.09.2002`) are always read **day first**. An impossible date (`31/02/2010`) is a row error. A two-digit year is refused ("write the year in full").
- **Real date cells** hold a number, and Excel may have saved a typed `08/09/2002` as 9 Aug on a computer set to US format. If the cell's display format is month-first and the day is 12 or less, the row gets an amber **"Check the date"** with a one-click swap.
- Every date is shown in words in the preview ("8 Sep 2002 · age 24 on 31 Dec 2026").

### 4.3 Player Name (Q5)

- First word → first name, the rest → last name. "Atharva Rajesh Angre" becomes `ATHARVA` / `RAJESH ANGRE`, so the Player ID is `atharva.rajeshangre.080902`. Both names are editable in the review.
- A single word is a row error. Only A–Z, space, hyphen and apostrophe are allowed.
- One extra **close** match rule: same DOB, same first name and the same last word of the surname. So "Atharva Angre" on file is offered for "Atharva Rajesh Angre" in the sheet. The admin always confirms a close match.

### 4.4 Files

- `.xlsx` and `.csv` only.
- At most 1 MB, 200 rows and 20 teams per file.
- The first sheet with the required headers is used.
- A `.xls` file or a password-protected workbook gets the "save as .xlsx" message.

### 4.5 Several teams in one sheet (Q1)

- **Rows are grouped by Coach Email.** One coach has one team at the desk (`coach.team` / `_teamOf`), so one email is one team. The preview shows one section per group, in sheet order.
- Within a group, Team Name, Coach Name, Coach Phone and the two passwords must be **the same on every row**:
  - A different **Team Name** inside one group means one coach is listed with two team names. This is a **team-level critical**: "Rajesh is listed with SGAM and SGAM-B. A coach has one team. Fix the sheet."
  - A different **phone or password** on some rows of a group is also a team-level critical. It is a typing slip, and guessing which value is right could lock a coach out.
  - A different **Coach Name** spelling only gets a note. The first row's spelling is used for a new coach, and an existing coach's account name is kept.
- **The same Team Name under two different emails** means two coaches, so two teams. The preview shows a note: "two teams named SGAM, coached by Rajesh and Sunil".
- **The same child in two teams of one sheet**: the second occurrence is a row critical (one child, one team per meet).
- Each team is independent. A critical problem in one team never stops the others (§10).

## 5. Matching and "Already mapped"

### 5.1 Coach (per team)

| Found | Preview | At Confirm |
|---|---|---|
| A coach with this **email**, active | **Existing coach** | Reuse. Passwords in the sheet are **ignored** (Q2). Only a *missing* phone or default player password is filled from the sheet. |
| A coach with this email, inactive | **Team critical** | Not imported. The Super Admin activates the coach first. |
| No email match, but the same **name or phone** as another coach | **Choose** | The admin picks "use this coach" or "new coach with this email". There is no default; that team waits until the admin answers. |
| Nothing found | **New coach** | Created with the sheet's name, email, phone, Coach Password and Player Password. |

"Not in this competition or level yet": the meet entry made at Confirm (`openDraft`) **is** the coach's entry into the meet and its level. Level belongs to the meet; coaches have no level field.

### 5.2 Team (Q7)

| Found | Preview | Action |
|---|---|---|
| The coach's active team, same name (case and spaces ignored) | **Existing team** | Reuse |
| The coach's active team, **different name** | **Existing team** + note: "sheet says *SGAM Thane*; the coach's team is *SGAM*" | Reuse the coach's team. Never renamed, no second team. |
| New coach, or a coach with no team | **New team** | Create it with the sheet's name |
| Team entered in this meet and **submitted** | **Unlock needed**, but only if the team has unmapped rows | The existing Unlock card, per team, with a reason (paid players stay paid). If every row is already mapped: "Nothing new to add", no unlock. |

### 5.3 Players: status per row

| Status | When | Colour | What happens |
|---|---|---|---|
| **Already mapped** | Exact match (name + DOB) **already entered in this meet for this team** | grey ✓ | **Accepted, nothing written**, no fee |
| **Already registered** | Exact match on this team or on no team, not held elsewhere at this level, not entered in this meet | blue | Linked to the existing Player ID and entered (a new entry, so it pays) |
| **Registered at another level** | Exact match whose team is at another level only | blue + note | Linked; becomes this team's at this level (`ensureForEntry claim`, emails as today) |
| **New player** | No match | green | Created at Submit: Player ID, the coach's default password, the coach as guardian; then entered |
| **Check** | A close match, or more than one candidate | amber | The admin picks "use this player" or "a different child". Only this row waits. |
| **Critical** | §5.4 | red | This row is not imported. The rest go ahead, and it is listed in the report. |

A sheet is refused **as a whole** only for file problems: a missing required column, an unreadable file, more than 200 rows or 20 teams, or no rows. Mapped rows, critical rows and critical teams never refuse the sheet.

### 5.4 Critical mismatch: the only red

**Row critical**: only that row is held back.

- Same name + DOB is **held by another team at this level**. The team is final per level. "A different child" is still offered for a real namesake, and it is audited.
- Same name + DOB is **already entered in this meet for another team**, including another team in this same sheet.
- **Gender** in the sheet differs from the player's account gender ([[entry-vs-account-gender]]).
- On an **unmapped** row: a required cell is missing or unreadable (name, DOB, gender, apparatus).
- The age rule fails: no group the player may enter, or the written group is too young for them.
- The apparatus is not offered for that gender at this meet.
- The squad is full for that age group (`maxTeamSize`).
- The same player appears twice in one team.

**Team critical**: that team's rows are held back, and the other teams import.

- The coach is inactive.
- A **new** coach's password fails the password rule, or is missing.
- The coach email is invalid.
- The group has two team names, or different phones or passwords on different rows (§4.5).

**Not critical, note only** (the row or team is accepted):

- An **already-mapped** player whose age group or apparatus in the sheet differs from the squad entry: "Sheet: Pole, Rope · entered: Pole — **kept as entered**" (Q3). The import never edits an existing entry, so nobody is charged twice. A real change is made in the review row or the coach's squad.
- A different spelling of an existing coach's or team's name.
- An existing coach's password or phone that differs from the account (ignored, Q2).
- A blank age group, which the COP rule fills.

The preview shows a count line for each team and one for the whole sheet. For example: "**3 teams · 60 rows · 52 already mapped · 5 new · 1 registered · 1 check · 1 critical**".

## 6. Passwords from the sheet (O1, Q2)

- **Coach Password** is the new coach's sign-in password, set through `authenticationService.register` and hashed, as when it is typed at the desk.
- **Player Password** is the coach's default player password. It is stored encrypted and is readable by the coach on their profile, as today. New players start with it. The slip does not print it.
- **An existing coach's passwords are never changed by a sheet.** A different value is ignored, with a grey note. The only exception is filling a **missing** default player password. Anyone holding a forwarded sheet could otherwise take over the account.
- The password rule is checked in the preview. A weak or missing password for a **new** coach is a team critical: fix the sheet and upload again.
- **The file is never stored.** Preview and Confirm each read the upload in memory. Draft rows and `imports[]` hold no passwords. The report download **leaves the password columns out**. Passwords never reach logs, audit records, error messages or the preview response, which only says `ok` / `weak` / `missing` / `ignored`.
- The Read me sheet says: "This file contains passwords. Send it only to the competition office, and delete it after import." Coaches are advised to change their password after first sign-in. It is not forced, per the earlier owner decision.

## 7. Fees and payment (per team)

There is no new fee code. Each team pays on its own, exactly as a single desk team does today:

- Only rows **not already mapped** become squad entries and are charged: the base fee, apparatus add-ons, and the per-player late fee past `feeDueDate` (`calculateTeamPaymentAmount` with `paidEntries`).
- A reopened paid team pays for newcomers only, and vacated paid places carry over ([[reopen-paid-team]]).
- Each team's payment is separate: its own Razorpay order, or the discount code, or ₹0 resubmit (Q-A).
- The preview shows each team's **expected total** from the same function, plus a sheet total. A team whose rows are all mapped shows ₹0 and "Nothing new to add" (no payment, no unlock).

## 8. Gender, apparatus, competition type

These are per row from the sheet (O2). The apparatus list goes through `addPlayerToAgeGroup` → `toCanonicalApparatus`, spread across the meet's `competitionTypes`, as the desk does today. Comp II/III entries come only from Finalize, never from the import.

## 9. Flow

```
1 Competition ─► 2 Coach & Team ─► Import teams from Excel
                                      │
                                      ▼
                     PREVIEW  (writes nothing)
     per team: coach · team · meet entry · rows by status · ₹ expected
     (answer coach choices and "Check" rows; download report)
                                      │ Confirm
                                      ▼
   for each team, one after another:
   coach reuse|create ─► team reuse|create ─► meet entry ─► form with its unmapped rows
                                      │
                                      ▼
   TEAMS FROM THIS SHEET   SGAM  ● Ready to review   [Open]
                           SSA   ● Unlock needed      [Unlock]
                           JMA   ✓ All mapped · ₹0
                           XYZ   ✗ Not imported: coach inactive
                                      │ Open
                                      ▼
   4 Players review (existing) ─► Submit ─► 5 Payment ─► 6 Slip ─► back to the list
```

### 9.1 Preview: `POST /api/desk/excel/preview?competitionId=` (writes nothing)

- **Body:** the raw `.xlsx` or `.csv`.
- **Checks:** scope through `_meetFor` (Admin: assigned meets only; Super Admin: any; end-date lock) and the fee window. Rate limited.
- **For each team:** `_check` runs on an **in-memory draft** that is never saved, plus the already-mapped pass.

Response:

```
{ file:   { name, rows, teams, problems[] },
  teams:  [{ key /* coach email */, teamName,
             coach: { state: 'existing'|'new'|'choose'|'critical', card?, candidates?[],
                      passwords: { coach, player } /* 'ok'|'weak'|'missing'|'ignored' */, notes[] },
             team:  { state: 'existing'|'new', name, sheetName, note? },
             entry: { state: 'none'|'open'|'submitted', needsUnlock, paidPlayers },
             critical?: reason,
             rows:  [{ excelRow, number, firstName, lastName, dobWords, gender, ageGroup, apparatus,
                       status: 'mapped'|'registered'|'other-level'|'new'|'check'|'critical',
                       player?: { loginId, name }, matches[], issues[], notes[] }],
             totals:{ mapped, registered, new, check, critical, expectedFee } }],
  totals: { … for the whole sheet } }
```

No password is ever sent back, masked or not.

**Screen:** new `DeskExcelPreview.jsx`.

- A sheet summary at the top, then one collapsible card per team. Each card has its coach, team and entry lines, any coach choice to answer, and rows grouped Critical → Check → New → Registered → Already mapped (that last group collapsed).
- Each row shows the Excel row and `#`, name, DOB in words, age, group, apparatus, status and the reason.
- **Download report**: the sheet with Team, Status and Problem columns, passwords removed.
- **Confirm import (N teams · M players)** is disabled only by a file problem. A team with an unanswered coach choice is skipped with a note, unless the admin answers first. Critical teams and rows are left out and listed.
- At 375 px the cards stack; from tablet width up each team's rows are a table. Design tokens only, no `white` utilities, no `type="number"`.

### 9.2 Confirm: `POST /api/desk/excel/start`

Body: the same file + `{ competitionId, coachChoices: { email: coachId|'new' }, matchChoices: { excelRow: { choice, player } } }`.

1. **Re-parse and re-check** the whole sheet. If anything differs from what the admin saw (for example, someone registered a player in between), return 409 with a fresh preview, so the admin confirms what is true now.
2. **For each importable team, one at a time:**
   - Coach: reuse, or `createCoach` with the sheet's values. Fill a missing phone or default player password on an existing coach. Audit `WALK_IN_COACH_CREATED { via: 'excel' }`, with no secrets.
   - Team: `ensureTeam`.
   - Meet entry + form: `openDraft`. If it answers `TEAM_SUBMITTED` while the team has unmapped rows, the team is listed as **Unlock needed**, and its rows are added after the unlock (the list's Unlock button runs the existing unlock, then `/start` for that team only).
   - Rows: `importExcel`, extended to take gender, apparatus and match choices from the sheet. It skips mapped and critical rows, and still skips rows already on the form, so Confirming twice adds nobody twice.
   - The form gets `batch` = this import's id. Audit `WALK_IN_EXCEL_IMPORTED { batch, team, mapped, added, critical }`.
3. **Return the batch:** `{ batch, teams: [{ teamName, coach, draftId?, state, counts, expectedFee, reason? }] }`.

`GET /api/desk/excel/batches/:batch` rebuilds the **Teams from this sheet** list from the forms that carry `batch`. A page reload or another desk can carry on. Each team's state comes from its form: Ready to review / Submitted, awaiting payment / Paid / All mapped / Unlock needed / Not imported.

### 9.3 Review, submit, pay, slip (per team)

These are unchanged, with three additions:

- (a) The review's "Already in the squad" list shows that team's mapped players.
- (b) Submit passes `registerPlayer(..., { notify: false })` and sends that coach **one** summary email with their team's new and linked Player IDs (Q4).
- (c) After the slip, the desk returns to the list.

The list also offers **Download report** for the whole sheet, with each Excel row's final outcome: the Player ID, "already mapped", or "not imported: reason".

## 10. Partial failure and transactions

There are no Mongo transactions (`BaseRepository` ignores sessions), and none are needed:

- **Preview** writes nothing.
- **Teams are independent.** A team critical, or a failure while creating one team at Confirm, never undoes or stops the other teams. The list shows which teams are done, and running Confirm again finishes the rest.
- **Within a team**, Confirm makes at most one coach, one team, one entry and one form. Each is looked up before it is created, so a retry continues where it stopped. If two desks import the same coach at once, the unique email gives an 11000 error, the desk re-reads, and the coach is reused.
- **Submit** is the existing resumable loop (`rows.$.player`, then `rows.$.entered`, under a submit lock). If row 37 fails, Submit again finishes the rest, and nobody is created twice. Payment opens only when every row is entered.
- **Critical rows never block the rest.** They are left out and listed in the report. After fixing the sheet, uploading it again maps everything already done and adds only the fixed rows. This is the O4 re-upload loop.
- **An abandoned team after Confirm** leaves a real coach, a team and an open form, which can be cancelled (existing route) or resumed from the list.

## 11. Invite-only levels (State / National / International)

No change. The desk entry is the invitation (`byDesk`), and `coachMayEnter` counts an entered team as invited afterwards. The preview notes "Invite-only meet: the desk entry counts as the invitation".

## 12. Changes, file by file

**Server**

- `utils/walk-in/excel-layout.util.js`: the MKXL2 columns and aliases (one header → field map).
- `services/walk-in/excel.service.js`:
  - flat-sheet `parse`: header row detection, `#`, grouping by Coach Email, name split, password, phone and gender columns, apparatus list or Yes/No columns, date-format warning, CSV;
  - MKXL1 is still read;
  - `report()` without the password columns.
- `services/walk-in/walk-in.service.js`:
  - `previewExcel`, `startExcel`, `excelBatch`;
  - the per-team mapped/critical pass;
  - `importExcel(answers)`;
  - `createCoach` taking the sheet's values, and filling a missing phone or default player password;
  - `_check` on an in-memory draft;
  - `submit({ notify: false })` plus the summary mail.
- `models/WalkInRegistration.js`: optional `batch` (string, indexed together with `competition`), optional `rows.excelNumber`. Additive only.
- `utils/walk-in/player-match.util.js`: the last-word close rule.
- `services/user/coach-player.service.js`: `registerPlayer(..., { notify = true })`.
- `services/auth/otp.service.js` + `notification.template.js`: `notifyCoachOfPlayerIds` (the summary).
- `routes/walk-in.routes.js`, `controllers/walk-in.controller.js`, `validators/walk-in.validator.js`:
  - `POST /excel/preview`, `POST /excel/start`, `GET /excel/batches/:batch`, `POST /excel/report`;
  - `userRateLimit` on all of them, raw body capped at 2 MB.
- `docs/openapi.js`, `Server/MEMORY/modules/walk-in-desk.md`.
- **No migration.** The new fields are optional, and the index is created by the schema at start.

**Web** (`Web/src/pages/desk/`)

- `DeskCoachStep.jsx`: "Import teams from Excel".
- New `DeskExcelPreview.jsx` and `DeskExcelTeams.jsx` (the list).
- `WalkInDesk.jsx`: preview → confirm → list → the existing steps per team → back to the list.
- `DeskFormStep.jsx`: the Excel tab takes MKXL2 rows for the chosen coach.
- `DeskSlip.jsx`: "Back to teams".
- The desk API service: four new calls.

## 13. Tests

**Server (jest)**: a new `tests/integration/walk-in-excel-bulk.test.js`, plus additions to `walk-in-desk-v2.test.js`.

- **Parser:**
  - the owner's sheet as `.xlsx` and as `.csv`; header aliases and column order;
  - `#` is ignored but reported; a missing required column gives a file error naming it;
  - dates: DD/MM text, real date cells, US format with day ≤ 12 gives "check", `31/02` is an error, a two-digit year is an error;
  - the name split;
  - MKXL1 is still read.
- **Several teams:**
  - 3 coaches → 3 groups;
  - one email with two team names → team critical while the others import;
  - one team with a different phone or password on some rows → team critical;
  - the same team name under two emails → two teams + a note;
  - the same child in two teams → the second row is critical;
  - more than 20 teams is refused.
- **The preview writes nothing:** collection counts are the same before and after.
- **Passwords:**
  - New coach: sign-in works with the Coach Password, the default player password is readable, and new players sign in with it.
  - A weak or missing password is a team critical.
  - An existing coach's passwords are unchanged, and the preview says "ignored".
  - An existing coach with no default player password gets it filled.
  - Passwords never appear in the draft, audit, logs, report or preview response.
- **Coach:** match by email → reuse; name or phone only → choose; inactive → team critical; none → created.
- **Team:** reuse; different name → reuse + note; none → create.
- **Already mapped (O4):**
  - Upload, submit, upload the same sheet again → every row is `mapped`, 0 added, ₹0, no error, no unlock.
  - The same sheet + 2 new rows for a paid team → 2 added, unlock asked for that team only, 2 charged.
  - A mapped row with a different apparatus or group → "kept as entered", the entry unchanged.
  - A mapped row with a different gender → critical.
- **Critical rows:**
  - held at this level by another team;
  - entered for another team;
  - squad cap;
  - apparatus not offered;
  - age.

  Only those rows are left out.
- **Failure and repeats:**
  - A failure while creating team 2 → teams 1 and 3 are done; Confirm again finishes team 2.
  - A failure at row k during submit → retry finishes it, with no duplicate `loginId`.
  - Confirm twice → one coach, one team and one form per team.
  - The batch list is rebuilt after a reload.
- **Other:**
  - invite-only meet;
  - end-date lock: Admin refused, Super Admin allowed; Admin on an unassigned meet → 403;
  - fees: the expected total equals the pay step's total for each team; late fee per new player;
  - one summary mail per coach and none per player.

**Web (vitest):**

- team cards and statuses render;
- the count lines are correct;
- critical teams and rows are left out of the Confirm count;
- passwords are never rendered;
- the list states are right;
- the 375 px layout.

**e2e:** add a two-team walk to `Web/e2e/walk-in-desk.spec.js`: upload → preview → confirm → list → team 1 submit + discount → team 2 submit + discount → upload again → everything mapped. Add a `desk-bulk` step to `setup:api` so the nightly chain runs it.

## 14. Local verification

- Launch `api-desk-v2-check` + `web-local-api` (local mongod, `EMAIL_PROVIDER=none`, never Atlas), on a fresh `mallakhamb_bulk_check` DB if needed.
- Walk through these as **Super Admin and as Admin**:
  1. A three-team sheet with two new coaches and one existing coach: preview → confirm → each team submit → discount → slip. Sign in as each new coach with the sheet password, and as one player with the Player ID and Player Password.
  2. The same sheet again: everything already mapped, ₹0, nothing asked.
  3. A paid team in the sheet with 2 new rows: unlock that team only, and it pays for 2.
  4. A sheet containing: a child held by another team at this level, a close match, a bad date, a gender mismatch, and one team with an inactive coach. Check the right statuses, that the other teams import, and that the report has no passwords in it.
  5. A State meet with an uninvited coach.
  6. A meet past its fee deadline, so the late fee applies.
- Device pass at 375 / 768 / 1280 / 1440 px, light and dark, with screenshots in the PR.
- Full Server jest, Web vitest, `npm run build`.

## 15. Deployment (only on the owner's go-ahead)

- Branch `feature/desk-excel-bulk-import` from master; review, then merge.
- **No migration**, so the deploy order does not matter. On OCI:
  1. `mallakhamb-deploy <sha>` on the standby (app-02) → STANDBY UPDATED.
  2. `takeover` (about 5 s).
  3. Deploy app-01.
  4. `takeover` back, so **app-01 is active**.
- Check: `ready` returns 200 on both, the new web bundle is served, and `POST /api/desk/excel/preview` returns 401 when signed out.
- **Render:** pushing master redeploys it. No new environment variables; `exceljs` is already installed.
- Not on a competition day.
- **Rollback:** redeploy the previous SHA the same way. The new fields are optional and the old code ignores them.

## 16. Size

| Part | Est. |
|---|---|
| Parser (flat multi-team sheet, all columns, dates, CSV, report) | 0.75 d |
| Preview + mapped/critical pass per team + Confirm + batch list API | 1.5 d |
| Sheet passwords + safeguards + summary mail | 0.5 d |
| Web preview + teams list + wiring | 1.25 d |
| Tests + local walk + device pass | 1.25 d |
| Docs + spec | 0.25 d |
| **Total** | **≈ 5.5 days** |

## 17. Remaining questions

Q1–Q7 are answered (top of this file). The multi-team choice raises two new ones:

| # | Question | Recommended |
|---|---|---|
| **Q-A** | Payment for a multi-team sheet: each team pays on its own (its own Razorpay order or discount code, its own slip), or **one combined payment** for the whole sheet? A combined payment needs new payment code: one order split across several teams' `paidEntries`, refunds, and a webhook that matches the order to several teams. | **Each team pays on its own.** This keeps today's payment code. |
| **Q-B** | If one team in the sheet has a critical problem (for example, an inactive coach or a weak password), import the other teams anyway and list that team as "Not imported"? Or refuse the whole sheet until it is fixed? | **Import the others.** This matches O4: only the critical part is held back. |

Nothing else is open. Answer Q-A and Q-B, and approve, and the build can start.
