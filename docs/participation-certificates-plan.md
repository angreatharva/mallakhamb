# Participation Certificates — Plan

Status: BUILT 2026-11-29 on feature/participation-certificates (rev 4 design). Part B (Help Desk) LIVE (62125dc); durable email counter on claude/email-send-log (merged into the feature branch). Server details: Server/MEMORY/modules/certificates.md.
Owner request: the Super Admin uploads a certificate template (PDF or image) once, the
system finds the fields, the Super Admin checks them once, and from then on every
player who performs at a meet gets a filled-in participation certificate, issued **once per meet** as soon as
that player's score is public and delivered to their **coach** (link by email + coach dashboard, §2A).

---

## 1. What the feature does (user view)

**Super Admin → new "Certificates" tab (template library)**
1. Upload a template: PDF (preferred) or PNG/JPG. One page.
2. The system proposes the fields it found, drawn as boxes on the template:
   - **Name** → player's full name, written on the line after "Name"
   - **Institution** → team name, written on the line after "Institution"
   - **Men's / Women's** → the one that does NOT apply gets struck through
   - **Pole / Rope (/ Hanging)** → the apparatus the player is NOT entered for get struck through
3. The Super Admin drags/resizes any box, changes font size/colour/alignment, adds a
   field the detector missed, or deletes a wrong one.
4. **Verify once:** the screen renders 3 sample certificates (a boy on Pole, a girl on
   Rope, a player on two apparatus, plus the longest real name in the database). The Super
   Admin ticks "These look right" → template becomes **Verified** and locks.
   Changing a verified template = "Duplicate & edit" (a new version). A meet that has already sent certificates keeps the
   version it sent, so certificates that went out can be re-issued exactly as they were.

**Super Admin → Competition create/edit modal → new "Participation certificate" section**
- Toggle: *Issue participation certificates to coaches* (off by default).
- Template picker (only Verified templates).
- Check that runs when you save: every apparatus this meet allows (per gender) must have an option on the
  template. Example: this meet allows Hanging for boys, but the template only says "Pole / Rope". In that case
  the Super Admin must either pick another template or tick "strike all listed apparatus".

**Super Admin / Admin (own meet) → "Certificates" board per meet**
- One row per entered player: Waiting for scores / Issued (time, downloads) / Not eligible (absent) / Revoked,
  plus per coach: link email Sent / Failed / Uncertain / No coach email, and emails used today vs. budget.
- Actions: Download PDF (any row), Correct snapshot (typo), Revoke, Copy coach link, Resend link email
  (Super Admin only, audit-logged), Pause for this meet, Reset dry-run.

**Everyone** — a **Certificates page on the website** (`/certificates`, linked from the home page next to
Results). Pick the competition, then narrow by team, gender, age group and apparatus (each optional) or search a name,
and **View** (opens the PDF) or **Download** each certificate, or download everything in the current filter as a ZIP.
A **QR code** (venue poster, coach dashboard, the meet's public results) opens the same page with the meet chosen.

**Admin / Super Admin → "Email coaches" desk** — shows the Gmail daily limit and what is left today, and lets the admin
**decide** how many coaches to email now. A partial send leaves the rest queued, and the admin continues the next
day (or ticks "continue automatically tomorrow"). Nothing is emailed without an admin pressing Send. See §2A.5.

---

## 2. Decisions taken (I recommend these; I'll change any you disagree with)

| # | Question | Decision | Why |
|---|---|---|---|
| D1 | When is a player "public"? | Use the existing single rule, `publishedPlayerScores()` (Sr Judge Final Submit **and** the Scorer's apparatus lock or the admin's whole-sheet lock). | The rule the results board uses. Two "public" rules would drift apart. |
| D2 | When a certificate is issued | As soon as the player's **first non-absent Competition I score is public**. *(Changed 2026-11-29: the apparatus now comes from the entry, so there's no reason to wait for every apparatus.)* | Earliest moment the player has provably performed. |
| D3 | Absent players | A player who is absent on **every** apparatus gets no certificate (shown as "Not eligible" on the board). | It's a *participation* certificate. |
| D4 | Once only | One certificate per **(meet, player)**, enforced by a unique database index. Competition II/III never issue another. | Owner rule. |
| D5 | **Gender, apparatus, age group** | All three come from the **entry** (owner, 2026-11-29): `registeredTeams.players.gender`, `.ageGroup`, and `.apparatus.competition_1` (canonical shape, read via `utils/data/apparatus.util`). Apparatus the player is NOT entered for get struck through. | Owner rule. Matches [[entry-vs-account-gender]] and [[canonical-entry-apparatus]]. |
| D6 | Snapshot | Name/team/gender/apparatus/age group are frozen into the ledger row at issue time. | A later rename or entry edit doesn't change a certificate already issued. |
| D7 | "Institution" | Team name. | What the owner said ("team"). |
| D8 | Recipient | The team's coach (`registeredTeams.coach → Coach.email`). Player not emailed (option exists, off). | Owner rule. Most players have no email of their own. |
| D9 | Delivery | **Certificates page on the website with filters + QR**, PDFs rendered by our server. Coach email is a **manual bulk send** by Admin/Super Admin with a visible daily limit and partial sends (§2A.4–2A.5). | 150 coaches + one personal Gmail account; owner accepts public certificates; owner wants to decide when mail goes out (2026-11-29). |
| D10 | Kill switch | Env `CERTIFICATES_MODE = off \| dry-run \| live` (default `off`). `dry-run` issues everything, the public page is visible only to logged-in Super Admin/Admin, and notice emails go to `CERTIFICATES_DRYRUN_TO` only. | Lets us test on live VMs before the meet without emailing real coaches. |

---

## 2A. Delivery decision: Gmail, Drive, or a public page + QR

### 2A.1 What already goes out through the Gmail API (inventory, 2026-11-29)
Every email goes through `EmailService`, whose only callers are in `services/auth/otp.service.js`.
The sender is **one personal @gmail.com account** (`EMAIL_PROVIDER=gmail-api`), not Workspace.

| # | Email | Trigger (caller) | Recipient | Meet-day volume |
|---|---|---|---|---|
| 1 | Password reset code | forgot password (`authentication.service` → `generateAndSendOTP`) | any user | low, but **critical**: judges/admins locked out on the day |
| 2 | Password changed | reset/change (`account.service`, `authentication.service`) | user | low |
| 3 | Confirm new email (code) | email change (`account.service`) | user | very low |
| 4 | Email changed | email change (`account.service`) | old address | very low |
| 5 | Your Player ID(s) | registration, ID reminder, SA add player (`authentication.service`, `super-admin.service`) | player/guardian | medium in registration week |
| 6 | Player ID for <name> | coach registers player, player joins team, SA add (`coach-player.service`, `player.service`, `super-admin.service`) | coach, **one per player** | **high on meet day at the walk-in desk** |
| 7 | Level team set | player's team for a level is fixed (`player-team.service`) | player + others | medium |
| 8 | Qualified: <final> | admin Finalize (`qualification.service`) | coach, one per final | ~1 per coach per final |

Nothing sends bulk mail today; all of it is transactional.

### 2A.2 The limit
- A personal Gmail account can send about **500 recipients per day**. Past that, Google returns 429 for **24 hours**, for
  **every** email above, including password resets (see `Server/docs/gmail-api-email.md`).
- 800–1,000 participants, emailed as attachments, means:
  - **one email per player:** 800–1,000 emails, over the limit by itself;
  - **one email per coach per lock wave** (the earlier plan): roughly 40–60 coaches × 3–6 waves = 150–350 emails, each 10–25 MB.
- Both, added to the desk's Player ID emails (#6) on the same day, can exhaust the quota. That would take password resets
  down in the middle of the meet. Bulk attachment emails from a personal account also get flagged as spam.
- **Conclusion: certificates must NOT be sent as attachments through this Gmail account.**

### 2A.3 Numbers with 150 coaches (owner, 2026-11-29)
Meet day on ONE personal Gmail account (≈ 500 per rolling 24 h):

| Email | Estimate per meet day |
|---|---|
| Player ID to coach, walk-in desk (#6) | 50–150 |
| Qualified: <final> to coaches (#8) | 50–150 (one per coach per final) |
| Password resets + changed notices (#1, #2) | 20–60 |
| Certificate link, one per coach | **150** |
| **Total** | **270–510**, at or over the limit |

So even one short email per coach can push the account over on the busiest day. Two conclusions:
1. Certificates must reach coaches **without depending on email**, which means a QR code and a public page (§2A.4).
   The email becomes an optional extra that is sent only while there is room left in the day's budget.
2. When the limit is hit anyway, admins need a way to get people back into their accounts without email,
   which is the **Password Help Desk** in Part B below.

### 2A.4 The Certificates page on the website (owner, 2026-11-29)
Public route **`/certificates`**, built like the existing public Results page (`Web/src/pages/public/PublicScores.jsx`),
reusing its filter bar and the `/api/public/competitions` list, so it looks and behaves like a page people already know.

**Filters, top to bottom (only the competition is required):**
1. **Competition**: only meets with certificates switched on and at least one issued.
2. **Team**: teams of that meet that have certificates, A→Z, with a count ("Shree Samarth Vyayam Mandir (12)").
3. **Gender**: Male / Female (from the entry, D5).
4. **Age group**: the meet's groups for that gender (labels via `ageGroupLabel`, custom groups included).
5. **Apparatus**: the apparatus that gender competes on at this meet; matches players **entered** for it (D5).
6. **Search**: name, as you type.

The filters sit in the URL (`/certificates?c=brmc26&team=…&g=Female&age=U12&app=rope`), so a link or QR can open a
ready-made view, and Back/refresh keep the selection.

**Results:** a list of cards (name, team, gender, age group, apparatus), newest first. Each card has:
- **View**: opens the PDF in a new tab (`Content-Disposition: inline`). Phones and iPhone Safari show PDFs natively.
- **Download**: the same PDF as an attachment, `Certificate - ARYA PATIL.pdf`.
- At the top: "**Download all (N)** as ZIP" for the current filter (capped at 200 per ZIP; above that it asks the
  user to narrow the filter, e.g. by team).
- Empty states: "No certificates yet: they appear here as scores are published" (meet on, nothing issued) and
  "Nothing matches these filters".

**QR code** (the `qrcode` package, already a dependency): the admin board offers **Download QR (PNG)** and
**Print A4 poster** pointing to `/certificates?c=<code>`. The same QR is on the coach dashboard's Certificates tab
(pre-filtered to the coach's team) and on the meet's public Results page ("Participation certificates →").

**Also on the coach dashboard:** a "Certificates" tab, the same component, locked to the coach's own team(s).

**Storage: our server, not Drive.** PDFs are rendered on demand from the template + the issue's snapshot (~30 ms),
so nothing is stored. Drive would use the same 15 GB as the sending Gmail account (~1 GB per meet), and a full
account stops Gmail sending, password resets included. A "copy the meet to Drive" archive can come later,
into a separate Google account (Phase 3).

**Protection for a public page:** `noindex`, per-IP rate limits (list 120/min, PDF 60/min, ZIP 6/min), issue IDs
are ObjectIds (can't be guessed by counting), only *issued* certificates show, and the Super Admin can revoke a
single certificate or switch the page off for a meet.

### 2A.5 "Email coaches" desk: the admin decides, with the daily limit in view (owner, 2026-11-29)
No coach email is sent automatically. On each meet's Certificates board there is an **Email coaches** panel.

**1. The limit, shown first (shared by everything the Gmail account sends):**
- "Gmail: **312 of 500** used in the last 24 h. **Keep 100 for password resets and other mail.** You can send
  **88** certificate emails now."
- Below it, the last 24 h split by kind (password reset, Player ID, qualifiers, certificates, other), and **"frees
  up"**: when the oldest sends drop out of the rolling 24 h window ("+40 at 18:10, +120 at 21:00").
- If Gmail has refused a send (429, from the Help Desk's `quotaExhaustedUntil`): a red banner "Gmail limit
  reached until ~HH:MM. Sending is paused" and Send is disabled.
- The limit (500) and the reserve (100) are settings the Super Admin can change (`EmailSettings`), not constants.

> Prerequisite found 2026-11-29: the 24 h counter the Help Desk added (`EmailService.sentAt`) is **in memory**, so a
> restart, deploy or failover resets it to 0 and the number on screen would be wrong. Phase 1 replaces it with a
> durable **`EmailSendLog`** collection: one tiny row per send attempt `{at, kind, competition?, outcome}`, TTL 48 h,
> indexed on `at`. Both VMs and Render read the same number, and the Help Desk banner switches to it too.
> `quotaExhaustedUntil` moves to the database as well, for the same reason.

**2. The coach list** (one row per coach with at least one issued certificate at this meet):
coach, team, email, certificates ready, status: **Not emailed** / **Emailed** (date, how many certificates the
email covered) / **New since last email** (+N) / **Queued** / **Failed** (reason) / **No email address**.
Filters: Not emailed (default), New since last email, Failed, All. Tick boxes + "select all in filter".

**3. Send:** the admin selects coaches (e.g. all 150 "Not emailed") and presses **Send…**. The dialog says:
"150 selected. **88 can go now** within today's limit. The other 62 stay queued." with two choices:
- **Send 88 now**: the rest stay **Queued (carried over)**.
- Optional tick: **Continue automatically when the limit frees up** (e.g. the next morning, after 07:00 IST), so the
  queue drains by itself while still keeping the reserve. Off by default: the admin decides.

The admin can also type a smaller number ("send 40 now"), for example to keep room for the desk on a busy day.

**4. Continue the next day:** the panel shows "**62 queued from yesterday** — Continue (up to N now)". One click sends
the next slice within the limit, oldest first. Repeat until done. Cancel queued removes the rest from the queue.

**5. Re-emails:** a coach already emailed is not in the default selection. "New since last email" lets the admin
deliberately send a follow-up ("8 more certificates are ready"). It is never automatic.

**6. The email itself:** short, no attachments: meet name, "N certificates for <team> are ready", a button linking to
`/certificates?c=<code>&team=<teamId>`, and "or scan the QR at the venue". The bulk Gmail account (`BULK_GMAIL_*`, optional,
the owner's step) is used if configured, with its own limit shown separately on the panel.

**Who:** Super Admin for any meet; Admin only for meets they run (server-checked). The limit is global (one Gmail
account), so the server **reserves** each send atomically against the shared counter: two admins pressing Send at the
same time can't go over the limit together.

## 3. Scalability across formats — the template model

Every template, whatever its format, is stored as **one-page PDF + a list of fields in PDF points**.
An image upload is wrapped into a PDF at its native size on upload. The renderer and editor
then only ever deal with one format.

```
CertificateTemplate {
  name, version, status: 'draft' | 'verified' | 'archived',
  source: { kind: 'pdf'|'image', fileName, sha256, bytes },   // original upload kept
  pdf: Buffer,                    // canonical one-page PDF (≤ 8 MB, stored in Mongo)
  page: { width, height },        // PDF points
  detectedBy: 'text-layer' | 'ocr' | 'manual',
  fields: [Field],
  verifiedBy, verifiedAt, createdBy, timestamps
}

Field =
 | { type:'text',   key, bind, rect:{x,y,w,h}, font, size, minSize, color, align, case:'as-is'|'upper'|'title' }
 | { type:'choice', key, bind, mode:'strike'|'circle'|'tick', multi:bool,
     options:[{ label, value, rect }], color, thickness }
```

**Bindings (`bind`)** form a whitelisted catalogue (one definition, `certificate-bindings.js`), so a new
template never needs code:
`player.fullName`, `player.firstName`, `player.lastName`, `team.name`, `coach.fullName`,
`competition.name`, `competition.place`, `competition.dates` ("12th & 13th December 2026"),
`entry.ageGroup` (label), `entry.gender` (choice: Male/Female), `entry.apparatus`
(choice, multi: Pole/Rope/Hanging), `certificate.number` (e.g. `BRMC-2026-0042`), `issue.date`.

Choice option values are matched with the existing normalisers (`apparatusKey`, gender
values), so the label printed on the template ("Men's", "Boys", "पुरुष") doesn't matter; only
the mapping does.

Meets point to a template: `Competition.certificates = { enabled, template, templateVersion, mode overrides }`.
One template can serve many meets, and every meet can have its own.

---

## 4. Field detection ("captures the fields")

Runs on upload. It only **proposes** fields, and the Super Admin always verifies them.

**A. PDF with real text (Canva/Figma/Word exports — the normal case).** Server-side
`pdfjs-dist` (legacy build, no canvas needed) → `getTextContent()` gives every word run with its
position and font size. Rules:
- Label `Name`, `Player name`, `Participant` → text field from just right of the label to the right
  edge of the text block, on the label's baseline, using the label's font size.
- `Institution|School|Club|Team|Organisation` → same, bound to `team.name`.
- Gender tokens `Men's/Women's/Boys/Girls/Male/Female` that appear near each other → one
  choice field (`entry.gender`), one option per token.
- Apparatus tokens `Pole/Rope/Hanging` → one choice field (`entry.apparatus`, multi).
- Positions of words inside a longer text run are estimated from the run's width (character count
  times the font's average width). This is why the verify step is mandatory.

**B. Image, or PDF with text turned into outlines.** Phase 2: add the PP-OCRv5 mobile
*detection* model to the existing OCR sidecar (`ocr/`, new `/detect` endpoint returning
word boxes and text). The same rules as in A then apply to its output. Until then these templates fall back to **manual placement**
(click "Add field", drag the box onto the template), which takes about a minute per template.

**C. Marathi templates.** Labels in Devanagari often come out garbled from PDF text layers, so detection
may find nothing and manual placement covers it. The values written onto the certificate are Latin (player names are English
capitals by rule, [[player-identity]]), so writing them is not a problem. Devanagari *values* are
out of scope for v1, because pdf-lib can't shape Indic scripts.

---

## 5. Issuing and notifying pipeline (the important part)

Two separate steps: **issue** (a certificate exists for a player, once) and **notify** (tell the
coach where to get it). "Only once" applies to issuing. Notifying is the manual Email coaches desk (§2A.5, §5.3).

### 5.1 Ledger — one row per (meet, player)
```
CertificateIssue {
  competition, player, team, coach,             // unique index (competition, player)
  template, templateVersion, certificateNo,     // certificateNo: per-meet serial, e.g. BRMC-2026-0042
  status: 'issued' | 'revoked',
  snapshot: { fullName, teamName, gender, apparatus[], ageGroup },   // from the ENTRY (D5), frozen at issue
  issuedAt, notifiedAt, downloads, lastDownloadedAt, revokedBy, revokedReason
}

CertificateEmailBatch {                          // one per press of Send
  competition, createdBy, createdAt, requested, autoContinue, status: 'active'|'done'|'cancelled'
}
CertificateEmail {                               // one per coach per batch
  competition, batch, coach, team, email, certificatesIncluded, issueIds[],
  status: 'queued'|'sending'|'sent'|'failed'|'uncertain'|'cancelled'|'no_recipient',
  carriedOver (bool), attempts, lastError, leaseUntil, messageId, sentAt, account: 'main'|'bulk'
}                                                // partial unique index: one 'queued' row per (competition, coach)
EmailSendLog { at, kind, account, competition?, outcome }                    // TTL 48 h — the durable 24 h counter
EmailSettings { dailyLimit: 500, reserve: 100, bulk: { dailyLimit, reserve } } // singleton, Super Admin edits
// Competition.certificates = { enabled, template, templateVersion, publicCode ('brmc26'), pagePublic, paused }
```
- The unique index on (competition, player) **is** the "only once" guarantee. Two processes racing the same player
  both try to insert, one wins, and the other gets a duplicate-key error and moves on. Competition II/III publishes find the row
  already there and do nothing.
- The **snapshot** is taken at issue. A download weeks later gives the same certificate even if the team is renamed or
  the entry edited. The Super Admin can **correct** a snapshot (typo) from the board, audit-logged; the same link then
  serves the corrected PDF. The PDF itself is **not stored**: it is rebuilt from template + snapshot
  (deterministic, ~30 ms), so storage doesn't grow with the number of certificates.

### 5.2 Trigger = reconciler + nudge (not a hook in each lock path)
There are 4 code paths that make scores public (Scorer apparatus lock, admin age-group lock,
admin lockScore, the save path with `isLocked`), plus unlock/relock. A hook in each one would
eventually miss one. Instead:

- `CertificateService.reconcile(competitionId)` reads the meet's published scores through
  `publishedScoreQuery` / `publishedPlayerScores`, finds Competition I players with at least one
  published non-absent row (D2/D3), and **issues** a ledger row for each one that has none yet, with the snapshot
  taken from the entry (D5). It is idempotent: running it twice changes nothing.
- **Nudge:** `ScoringService._afterScoreChange` (already called by every score write and lock)
  calls `certificateService.nudge(competitionId)`, which debounces 60 s per meet.
- **Heartbeat:** a background job (same shape as `CompetitionStatusService`: `setTimeout`
  re-scheduled from inside the tick, `unref`) runs every 5 min over meets with `certificates.enabled`
  that are `ongoing` or ended less than 2 days ago. It catches anything a nudge missed (e.g. a restart in the
  middle of a debounce).
- Never throws into scoring: a certificate failure must never fail a score save.
- Issuing doesn't depend on email at all: the coach page shows the certificate the moment it is issued.

### 5.3 Email coaches (manual bulk send, the only part that uses Gmail)
- `POST …/certificates/email` `{coachIds | filter, sendNow: n, autoContinue}` creates a `CertificateEmailBatch` and one
  `CertificateEmail` per coach (`queued`). A coach already queued elsewhere is skipped, so they can't be queued twice.
- **Allowance** = `dailyLimit − reserve − sent in the last 24 h` (from `EmailSendLog`), never below 0. The server sends
  `min(n, allowance)` rows **right away**, oldest first; the rest stay `queued` with `carriedOver: true`.
- **Atomic reservation:** before each send, insert the `EmailSendLog` row (outcome `reserved`), then count. If the count is
  over the allowance, delete the row and stop. Two admins (or two VMs) therefore can't overshoot together.
- The sender claims rows `queued → sending` with a 5-minute lease (`findOneAndUpdate`), 1 email per ~1.5 s (gentle on Gmail).
- Gmail OK → `sent` (log row → `sent`). Clear failure → `failed` (shown; "Retry failed" button). **429** → stop the
  whole batch, set the durable `quotaExhaustedUntil`, everything else stays `queued`. Crash or timeout after the
  request left → `uncertain`, never auto-resent (the admin sees it and decides).
- **Continue:** `POST …/certificates/email/continue {n}` sends the next slice of queued rows within the allowance.
- **Auto-continue (opt-in per batch):** the heartbeat job checks hourly after 07:00 IST and sends what the allowance
  permits, until the batch is done. It always keeps the reserve.
- The email lists the number of certificates at send time (`certificatesIncluded`). Players issued later show as
  "New since last email" on the board.

### 5.4 Public page and download routes
- `GET /api/public/certificates/competitions` → meets with certificates on (id, name, code, dates).
- `GET /api/public/certificates?c=&team=&gender=&ageGroup=&apparatus=&q=&page=` → filtered list (name, team,
  gender, age group, apparatus, issueId) + the filter options that have results (teams with counts, etc.). Paged at
  100, indexed on `(competition, snapshot.teamName/gender/ageGroup/apparatus)`.
- `GET /api/public/certificates/:issueId.pdf?dl=1` → renders the PDF (`inline` to view, `attachment` with `dl=1`).
- `GET /api/public/certificates/zip?<same filter>` → streams a ZIP (`archiver`), max 200 files.
- Coach dashboard: the same list locked to their team(s) via `teamCoachOf(req)`.
- Admin board: everything above + QR PNG / A4 poster, revoke, correct snapshot, the Email coaches panel.
- Web: `/certificates` public page (lazy-loaded route), coach "Certificates" tab, admin/Super Admin board.

### 5.5 Email plumbing changes
- **`EmailSendLog`** replaces the in-memory 24 h counter (Help Desk and certificates both read it). `EmailService.sendEmail`
  takes a `kind` (`password_reset`, `player_id`, `qualifiers`, `certificates`, …) so the panel can show the split. Every
  existing caller in `otp.service.js` passes its kind.
- **Durable `quotaExhaustedUntil`** (in `EmailSettings`), so a 429 seen by one VM pauses the other too.
- `EmailSettings` (limit, reserve), editable by the Super Admin.
- Optional second account: `BULK_GMAIL_CLIENT_ID/SECRET/REFRESH_TOKEN/USER` → a second Gmail adapter, chosen with
  `sendEmail({ channel: 'bulk' })`, with its own limit on the panel.
- No attachments, so no adapter changes for certificates. New template `certificate.template.js`.

---

## 6. Rendering (pdf-lib)

- New Server deps: `pdf-lib`, `@pdf-lib/fontkit`, `pdfjs-dist` (detection only). Pure JS, so they work the same on
  Windows, Render and the ARM VMs.
- Bundled OFL fonts in `Server/assets/fonts/`: Poppins Regular/SemiBold/Bold (matches the sample),
  Noto Sans. Only fonts on this list can be chosen in the editor.
- Text: a long name shrinks to fit inside `rect.w`, down to `minSize`. If it still doesn't fit, the board shows a warning and
  the verify step tests the longest name in the database.
- Strike: a line through the middle of each non-matching option's box, using the field's colour and thickness
  (default: template ink colour, 1.6 pt). `circle` / `tick` modes are there for templates that use them.
- Output: PDF/A-ish settings (fonts embedded, metadata title = "Participation Certificate – NAME").

---

## 7. Limits and risks

| Risk | Handling |
|---|---|
| **Gmail daily send quota** (personal Gmail ≈ 500/day, shared with password resets) | QR + public page need no email. Coach email is a manual bulk send: the admin sees the limit, sends what fits (keeping a 100 reserve), and continues the next day. A 429 pauses it. The counter is durable (EmailSendLog). |
| Download load on meet day | Rendering ~30 ms/PDF, ZIP 1–2 s; per-IP rate limit; 1,000 certificates ≈ 30 CPU-seconds in total, spread over the day. |
| Public list of all participants | Accepted by the owner (same data as the public results). `noindex`, rate limits, ObjectIds that can't be guessed by counting. The Super Admin can revoke one certificate or pause the page. |
| Coach never sees the email | Not needed: QR poster at the venue, coach dashboard, public results link. The email is a bonus. |
| Gmail limit hit on meet day | Certificate email budget + bulk account option (§2A.5); Password Help Desk for resets (Part B). |
| A Scorer unlocks after a certificate was issued | Nothing changes (issued once). The snapshot already holds the right name/team. |
| Template file size | Upload warns over 2 MB and refuses over 8 MB (a smaller template = faster downloads on phones). |
| Wrong template mapping | Verify step blocks use until the Super Admin confirms the samples. Dry-run on live before the meet. |
| Two VMs / failover | Only the active VM runs the API. The lease and unique index make it safe even if both ever ran. |
| Template changed mid-meet | The meet stays on `templateVersion` once anything has been sent. A new version only applies when the Super Admin explicitly switches. |

---

## 8. Build phases

Order: **Part B (Password Help Desk) first**, because it's small and protects the meet even if certificates slip. Then Part A.

**Phase 1 — before the 12–13 Dec meet**
1. Part B in full (§B.4).
2. Models `CertificateTemplate`, `CertificateIssue`, `CertificateEmailBatch`, `CertificateEmail`, `EmailSendLog`,
   `EmailSettings` (schemas own their indexes, so no
   migration is needed). `Competition.certificates` subdocument (optional, defaults off).
3. `certificate-bindings.js` (catalogue), `certificate-renderer.service.js` (pdf-lib),
   `certificate-detector.service.js` (pdfjs text layer → proposed fields).
4. `certificate.service.js`: reconcile/issue, nudge, heartbeat job, coach email + budget guard, board queries,
   QR PNG + A4 poster. Wiring: bootstrap container, `server.js` start, `_afterScoreChange` nudge.
5. Email: 24 h sent counter + `quotaExhaustedUntil` in `EmailService` (shared with Part B), optional bulk account,
   certificate email template.
6. Routes (`/api/superadmin/certificates/...`, `/api/admin/competitions/:id/certificates`):
   upload (`express.raw`, 8 MB, PDF/PNG/JPEG), get template PDF, save fields, sample preview,
   verify, duplicate; meet board list, download, correct snapshot, revoke, resend coach email, QR/poster,
   pause, reset dry-run. Public `/api/public/certificates/:code` routes + coach dashboard route (§5.4).
   Validators, OpenAPI entries, competition-scope checks (admin = own meet only, [[competition-scope-enforcement]];
   coach = own team only, `teamCoachOf(req)`).
7. Web: Super Admin "Certificates" tab with the editor (pdfjs-dist lazily loaded only on this page;
   boxes as absolutely-positioned overlays in PDF-point space scaled to the canvas; works with touch for
   iPad), Competition modal section, per-meet board (Super Admin + Admin), coach dashboard
   "Certificates" tab, public `/certificates` page with the filters (§2A.4), the Email coaches panel (§2A.5), QR on the meet's public results. Prime Time tokens, no colour
   literals, Light/Dark.
8. Env: `CERTIFICATES_MODE`, `CERTIFICATES_DRYRUN_TO`, optional `BULK_GMAIL_*`,
   `PASSWORD_HELPDESK_ENABLED` in `checkEnv`, `app.env.example`, Vault list, `render.yaml` (`sync:false`).
9. Metrics: `mallakhamb_certificates_issued_total`, `mallakhamb_certificate_downloads_total`,
   `mallakhamb_certificate_emails_total{outcome}`, `mallakhamb_helpdesk_actions_total{action}` + Grafana alerts on
   email `failed|uncertain` and on Gmail 429 (to propose before applying, since that touches Grafana Cloud).

**Phase 2** — OCR `/detect` in the sidecar for image/outlined templates. Public verify page
(`/verify/<certificateNo>`, QR field type on the template).

**Phase 3** — "Export meet to Drive" archive button (a separate Google account). Optional "also email the player".

---

## 9. Testing locally

1. **Unit (jest):** bindings, detector on the real template PDF (fixture in
   `Server/tests/fixtures/certificates/`), renderer geometry (striking Women's for Male, keeping both
   apparatus for a two-apparatus player), eligibility (D2, D3), snapshot from the entry (D5: the entry's gender, age
   group and apparatus win over the account's), name shrink-to-fit, budget guard arithmetic.
2. **Integration (mongodb-memory-server):** publish → nudge → issue + at most one email per coach; more publishes
   → more issues, no second email; Comp II lock → nothing new; two concurrent reconcilers → one row;
   crash between claim and send → `uncertain`, not resent; 429 → email paused, issuing continues; budget
   reached → `held_budget`, then sent the next hour; absent everywhere → not issued; public routes: unknown code 404,
   revoked certificate 404, paused meet 404, rate limit 429.
3. **Help Desk (Part B):** the scope matrix (an Admin can't see other meets' accounts or any admin), the code shows
   with no reason asked and each showing is audited, the revealed code works on the normal Forgot-password screen, the encrypted copy is gone after use
   or expiry, simulated 429 → banner + `held_quota` rows, change email signs the account out everywhere.
4. **Mail:** local capture adapter writes emails to `Server/logs/mail-capture/`. One real Gmail API send in
   dry-run to the Super Admin inbox (check it lands in Inbox, not Spam, and the link opens on a phone).
5. **Browser walk** (local launch config + `npm run setup` seed chain): upload the real template →
   fix boxes → verify → enable on a seeded meet → judges score + Scorer locks Pole for one age group →
   within ~60 s the players appear on `/certificates` (check every filter combination) → scan the board's QR with a
   real phone → the right players, strikes, names, age group → Email coaches with the limit set to 10: 10 sent,
   the rest queued → Continue → the rest sent; two browsers pressing Send together never exceed the limit → lock Rope → more players, "New since last email" →
   Comp II lock → nothing new → team ZIP works. Then Part B: set the budget to 0 / simulate 429, request a password
   reset as a coach, read the code on the Help Desk as that meet's Admin, reset with it. Desktop Chrome, iPad size,
   phone size, iPhone Safari download behaviour.
6. **Load:** 1,000 issued certificates on a seeded meet with 150 teams; 50 parallel team ZIPs + 200 parallel PDFs
   through the perf harness; p95 under 3 s on a 1-OCPU-like limit.
7. **e2e chain:** new step `certificates` after `scores --stage=one`, asserting one ledger row per
   performing player and zero duplicates after the finals steps.
8. Server jest + Web vitest full suites green; `docs:openapi:check`.

## 10. Going live on both VMs

1. Merge to master after review. **Push = Render deploy**, so push on a non-competition day.
2. Vault: add `CERTIFICATES_MODE=dry-run`, `CERTIFICATES_DRYRUN_TO=<super admin email>`,
   `PASSWORD_HELPDESK_ENABLED=true` (+ `BULK_GMAIL_*` if the owner made the second account). This is a new api-env
   version; both VMs read Vault.
3. Zero-downtime switch as on 2026-11-23: deploy the **standby** → promote + `takeover` (timer
   paused) → old active demotes → deploy it as standby → switch back. No migration in this
   release, so the order is free. `npm ci` on the VMs pulls the new pure-JS deps. Check the font
   assets are in the deploy bundle.
4. On live:
   - Help Desk: request a reset for a test coach, reveal the code as Admin, check History.
   - Certificates: upload the real template, verify, enable on the Bhausaheb Ranade meet. Do a dry-run with a
     hand-locked trial category on the Trails meet: the public page is visible only to admins in dry-run, and the email
     goes to the Super Admin inbox. Scan the QR from a phone. Then **Reset dry-run**.
5. Switch Vault to `CERTIFICATES_MODE=live` the day before the meet (restart the active VM; the standby reads
   Vault when it takes over). Print the QR poster for the venue.
6. Rollback: `mallakhamb-deploy <previous sha>`, or just set `CERTIFICATES_MODE=off` /
   `PASSWORD_HELPDESK_ENABLED=false` (no code change).

## 11. Timeline vs. the December meets
Code freeze for the cutover is 5 Dec, Meet 1 is 12–13 Dec. Part B ≈ 1 day, Part A Phase 1 ≈ 3–4 days, + 1 day of
testing. If Part A isn't green by ~8 Dec, ship it with `CERTIFICATES_MODE=off` and switch it on after Meet 1: the
reconciler issues every certificate the meet has earned. No manual step is needed, and the once-only ledger makes a late
run safe. Part B should be live for Meet 1 regardless.

---

## Part B — Password Help Desk (Super Admin + Admin)

### B.1 Why
On a meet day the Gmail limit can run out (§2A.3). Then forgot-password codes don't arrive and people are locked out.
The owner wants Super Admins and Admins to **see the reset codes** and to change an account's email, so nobody depends
on Gmail to get back in.

### B.2 What exists today
- Reset codes are stored **only as a hash** (security audit 2026-10-31, H3), so today nobody can read a code after
  it is sent.
- The Super Admin already has, in Fix → Accounts, **reset to a temporary password** (shown once, signs out
  everywhere, audit-logged) and **edit email**. Admins have neither.
- `data-encryption.util` (AES-256-GCM, `DATA_ENCRYPTION_KEY`) already stores one value that has to be read back:
  the coach's default player password. The same pattern fits here.

### B.3 Design
**A reset-request log.** Every forgot-password (and email-change) code writes a `PasswordResetRequest` row with:
- the account (type, id, name) and its login (email or Player ID);
- requestedAt and expiresAt (the code's own expiry);
- the code **encrypted** (AES-GCM, never plain text);
- delivery status: `sent` / `failed` / `held_quota` / `no_email`;
- usedAt and revealedBy[].

A TTL index deletes rows 7 days after expiry. The account itself keeps only the hash, as today. The encrypted copy
lives only on this row and is wiped the moment the code is used or expires.

**New screen: "Password Help Desk"** (Super Admin dashboard tab + Admin dashboard tab, phone-friendly because it is
used at a venue desk):
- **Banner:** Gmail OK, or **"Gmail daily limit reached — codes are not being emailed until ~HH:MM"** (from
  `quotaExhaustedUntil`), plus emails sent in the last 24 h vs. the limit.
- **Live list** (refreshes every 15 s) of reset requests from the last 24 h: who, when, delivery status, expires in.
- **Show code:** shown **directly in the list, no reason asked** (owner, 2026-11-29), while the code is still valid.
  Each time a code is shown it is still audit-logged (who saw whose code, when). The person types it on the normal
  Forgot-password screen, so **the user flow doesn't change**.
- **Issue new code** (the old one expired or used up its tries): makes a fresh code and shows it, without emailing.
- **Set temporary password:** the existing Super Admin tool, now also here and for Admins in scope.
- **Change email** (coach / player / judge), with a reason, audit-logged, and signs the account out everywhere. This also
  fixes "my email is wrong, so the code never arrives".
- **Search** any account in scope by name / email / Player ID, to issue a code on the spot without a request.

**Who can act on whom (checked on the server, not by hiding buttons):**

| Account | Super Admin | Admin |
|---|---|---|
| Player | yes | only players entered in a meet the Admin runs |
| Coach | yes | only coaches with a team in the Admin's meet |
| Judge | yes | only judges seated in the Admin's meet |
| Admin | yes | **no** |
| Super Admin | **no** (own profile only) | **no** |

Scope goes through the existing competition-scope helpers ([[competition-scope-enforcement]]).

**Safety rails**
- Every code shown, new code, temporary password and email change goes to the audit log (Super Admin History).
  Showing a code needs no reason; temporary password and email change keep their reason field, as in Fix → Accounts.
  History gets a "codes shown today" filter.
- Rate limit: 30 reveals per Admin per hour.
- The code stays single-use, with the same 5-wrong-guesses cap and the same expiry.
- The account holder still gets the "password changed" email when Gmail has room.
- `PASSWORD_HELPDESK_ENABLED` (default `true`) switches the reveal feature off without a deploy (Vault + restart).
- Trade-off, stated plainly: this undoes part of audit item H3. A code becomes readable by an authorised admin for its
  lifetime of a few minutes. That is the owner's explicit choice, and the audit trail and scope limits are its price.

### B.4 Build items
1. `PasswordResetRequest` model (TTL index), written by `otp.service.generateAndSendOTP` and `sendEmailChangeCode`.
   Its delivery status comes from `_sendInBackground`'s result, and the row is wiped on a successful `verifyOTP`.
2. `EmailService`: 24 h counter + `quotaExhaustedUntil` (shared with Part A §5.5).
3. `password-helpdesk.service.js` + routes `/api/superadmin/helpdesk/*`, `/api/admin/helpdesk/*`: list, reveal,
   issue code, temporary password, change email, search. Validators, OpenAPI, scope checks, audit records.
4. Web: "Help Desk" tab on the Super Admin and Admin dashboards.
5. Tests: see §9 item 3.

---

## 12. What I need from you
- **OK on §2A.4–2A.5 (rev 4):** the filtered Certificates page + QR, and the manual Email coaches desk.
- **OK on Part B**, especially the trade-off in B.3 (codes readable by admins in scope, audited).
- Optional: a second Gmail account just for bulk mail (§2A.5). This step is yours.
- The **original A4 PDF** of the template (the screenshot is 480 px wide: enough to design from, not enough to
  detect from). Also the Marathi version, if there is one.
- Answered 2026-11-29: the sending account is a personal @gmail.com (≈ 500/day); about 150 coaches per meet; gender,
  apparatus and age group come from the entry; public certificates are acceptable.
