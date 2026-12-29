# Competition requests ("Host a competition")

Status: **BUILT** (2026-12-29), all recommended answers; not deployed. Set `COMPETITION_REQUEST_EMAILS` before release. Branch: `feature/competition-requests`, cut from master `decb4c0`.

## 1. Goal

An organiser who wants to run their meet on this software asks for it first:

1. They press **Host a competition** on the first screen of the home page.
2. They fill the same details as the Super Admin's Create Competition popup, plus their own contact details.
3. The two owner addresses (your Gmail and mallakhambindia@gmail.com) each get an email.
4. The Super Admin sees the request under Management and approves or rejects it.
5. **Approve creates the competition automatically.** Nobody retypes anything.

The Super Admin's own **Create** button stays as it is and needs no request.

## 2. Decisions for the owner

The plan is written for the recommended answer. Only a different answer changes it.

| # | Question | Recommended | Why |
|---|---|---|---|
| D1 | Must the organiser sign in to send a request? | **No** | A new organiser has no account, and no existing role fits. Spam is handled in §7. |
| D2 | On approval, who can manage the meet? | **The organiser gets an Admin account for that meet only.** You can untick this and pick existing admins. | The popup requires at least one admin. Without this the meet is created but the organiser cannot open it. |
| D3 | Is the organiser emailed the decision? | **Yes**, on approve and on reject (with your reason) | Otherwise they never learn the result. |
| D4 | Who receives the entry fees? | **You do.** The form says so before they submit. | The app has one Razorpay account, yours. Fees for a hosted meet land there, and you settle with the organiser yourself. Paying organisers directly is a separate project. |
| D5 | Can you change the details before approving? | **No.** Approve as sent, then use the existing Edit. | Editing before approval needs a second edit flow. If something important is wrong, such as the fee or level, reject with a reason, because an approved meet is visible to coaches at once. |

## 3. What the organiser sees

### 3.1 Home page, first screen

The button goes in the hero, in the empty space beside मल्लखांब and the tagline. On the live site at 1366×768 that row is 960 px wide and the text uses about 290 px of it, so the button adds no height and the login row does not move.

```
Laptop / tablet                                 Phone, upright
┌────────────────────────────────────────┐      ┌───────────────────────────┐
│ MALLAKHAMB                             │      │              MALLAKHAMB   │
│   COMPETITION                          │      │             COMPETITION   │
│ मल्लखांब                 Running a meet? │      │ मल्लखांब [Host a competition]│
│ Registration, judging… [Host a competition]   │ Registration, judging and… │
├──────┬────────┬───────┬───────┬────────┤      ├────────┬────────┬─────────┤
│LOG IN│ PLAYER │ COACH │ JUDGE │ ADMIN  │      │  LIVE  │ PLAYER │ COACH   │
└──────┴────────┴───────┴───────┴────────┘      └────────┴────────┴─────────┘
```

- Plain `<Link className="ui-btn ui-btn--line ui-btn--lg" to="/host-competition">` in `Home.jsx`, inside `.hero__aside`, which becomes a two-column grid in `home.css`. The outlined style keeps the orange Log in buttons as the main action.
- Phones use the 1280 px layout scaled down, so the button needs its own size under `[data-device="phone"]`: at least 84 px tall there, like the Log in buttons.
- `.hero__aside` is hidden in desktop windows under 500 px tall, so the button is hidden there too. A second link in the footer's "On this site" list covers that case.

### 3.2 The form, `/host-competition`

A public page with the same header as `/certificates`. It uses the normal phone width, not the home page's scaled layout.

**Your details:** name, organisation, email, phone (all required), and an optional message.

**Competition details:** the popup's fields, from the same component (§5.1), with these differences:

| Popup field | On the request form |
|---|---|
| Name, Level, Place, opening date, fee deadline, start, end | Same |
| Base fee, late fee, apparatus fees, max team size | Same |
| Competition types and apparatus, age groups, custom age groups, description | Same |
| Year | **Not asked.** Taken from the start date, so the two cannot disagree. |
| Assign admins | **Not shown.** A visitor must not see the admin list. Handled by D2. |
| Certificates | Not shown. Set up after the meet exists, as today. |

- State, National and International show a note: these meets are by invitation, and coaches are invited after approval.
- The fee section carries the D4 line about who collects the money.
- After sending, the form is replaced by "Request sent. We will reply to *their email*." If sending fails, everything they typed stays.

## 4. What the Super Admin sees

**Management → Requests**, a new section next to Competitions, with a count of waiting requests.

- Pending first, then decided. Each row shows the meet, level, place, dates, organiser and when it was sent.
- Opening one shows every detail, with the organiser's phone and email as tap-to-call and tap-to-mail links.
- **Approve** opens a dialog with "Give *name* (*email*) admin access to this meet" (ticked) and the existing admin picker. It reminds you to call the number first, because the email address has not been verified.
- **Reject** asks for a reason, which is emailed to the organiser.
- The **Overview** tab shows "2 competition requests waiting" when there are any. This matters because an email can fail, and because opening the emailed link while signed out lands on Overview after login.

## 5. Build: Web

### 5.1 One form, two places

The popup's fields live inside `SuperAdminManagement.jsx` (about 1,730 lines). Copying them would give two forms that drift apart, so they move out:

- `components/competition/CompetitionFormFields.jsx`: the fields.
- `utils/competition/competitionForm.js`: blank form, the checks, and the payload builder. Create and Update each carry their own copy of these checks today, so this also removes a duplicate.

The popup must look and behave exactly as before. The labels do not change, because `e2e/support/superadmin-flows.js` finds fields by label. `customAgeGroupsForm.js` is reused as is.

### 5.2 Files

| File | Change |
|---|---|
| `pages/public/HostCompetition.jsx` | New page |
| `routes/lazy-pages.js`, `routes/index.jsx` | Route `/host-competition` |
| `App.jsx` | Add the path to the pages that draw their own header |
| `pages/public/Home.jsx`, `home/home.css`, `home/footer.html` | Button and footer link |
| `pages/superadmin/CompetitionRequests.jsx` | New: list, detail, approve and reject dialogs |
| `pages/superadmin/SuperAdminManagement.jsx` | New section; use the shared fields; open on `?section=requests` |
| `pages/unified/UnifiedDashboard.jsx` | Waiting notice on Overview |
| `services/user/super-admin.api.js` and the public API service | Four calls |
| `public/sitemap.xml` | Add the page |

## 6. Build: Server

### 6.1 Data: `models/CompetitionRequest.js`

| Field | Notes |
|---|---|
| `requester` | `{ name, organisation, email, phone, message }` |
| `competition` | The checked competition details, ready for creation |
| `status` | `pending`, `approved` or `rejected` |
| `decidedBy`, `decidedAt`, `rejectReason` | Filled on decision |

Index `{ status: 1, createdAt: -1 }`, declared in the schema as the project does now. It is a new collection, so there is no migration and existing data is untouched.

### 6.2 Endpoints

| Method and path | Who | Does |
|---|---|---|
| `POST /api/public/competition-requests` | Anyone, rate limited | Check, save, email the owners. Returns only success. |
| `GET /api/superadmin/competition-requests?status=` | Super Admin | List |
| `POST /api/superadmin/competition-requests/:id/approve` | Super Admin | `{ giveRequesterAccess, adminIds }` |
| `POST /api/superadmin/competition-requests/:id/reject` | Super Admin | `{ reason }` |

Logic goes in `services/competition/competition-request.service.js`, registered in `bootstrap.js`.

### 6.3 Checking a request

- Split the checking half of `superAdminService.createCompetition` into `buildCompetitionBody(payload)`, used by both create and request. A request that is accepted therefore passes the same rules at approval.
- **Copy only named fields from the visitor.** `createCompetition` currently saves whatever it is sent. That is acceptable from the Super Admin but not from the public, who could otherwise set `registeredTeams`, `status` or `admins`.
- Run the `Competition` model's own validation as well. It catches a missing name or an end date before the start.
- The start date must be in the future.
- Refuse a name, place and year that already exist, with a clear message. The database enforces that combination as unique, deleted meets included, so approval would fail later anyway.
- Do not reuse `competition.validator.js`: its `.escape()` would store "A & B" as `A &amp; B`.

### 6.4 Approving

The steps run in this order, and each can safely be repeated:

1. Load the request. Stop if it is already decided, or if its start date has passed.
2. If access is ticked, find the Admin with that email or create one with a random password nobody sees. Refuse if that account is deactivated.
3. Create the competition through the existing `createCompetition`, **using the request's own id as the competition id**. A double click or a retry after a crash then finds the first one instead of creating a second.
4. Link the admins with the existing `assignAdminToCompetition`, which is safe to repeat.
5. Mark the request approved.
6. Email the organiser.

If a step fails, the request stays pending, the reason is shown, and Approve can be pressed again.

### 6.5 Emails

All use the existing `sendNotification` template, which already escapes typed text.

| When | To | Content |
|---|---|---|
| New request | Each owner address, separately | Meet, level, place, dates, organiser, phone, link to Requests |
| Approved | Organiser | Meet is live. New account: set a password at `/forgot-password?role=admin`, then sign in at `/admin/login`. No password is ever emailed. |
| Rejected | Organiser | The reason |

- The owner addresses come from a new setting, `COMPETITION_REQUEST_EMAILS` (comma separated). There is no default, so local and test runs never email you. If it is empty, the server warns at startup.
- The request is saved **before** any email is sent, and a failed email never fails the request.

## 7. Abuse and safety

This is the first public form that both stores data and sends email. The Gmail account allows 500 emails a day, shared with password resets, so a flood here could block logins.

| Risk | Guard |
|---|---|
| Scripted flood | 5 requests per hour per IP address, always on (as on the public Certificates page) |
| One person repeating | At most 3 pending requests per email address |
| Using up the Gmail limit | Owner alerts stop after 20 requests in 24 hours. Later requests are still saved and shown. |
| Simple bots | A hidden field that people never fill |
| Using the form to email strangers | Nothing is sent to the typed address until you decide |
| Someone posing as an organisation | You call the number before approving. Admin access covers that one meet only. |

Requests hold names, phone numbers and emails, visible to the Super Admin only.

## 8. Order of work

| Step | Contents | Done when |
|---|---|---|
| 0 | Land the **Nearby Competitions** work first. It is uncommitted on master and edits the popup's Place field, which step 2 moves. Then rebase this branch. | Master is clean |
| 1 | Server: model, checks, endpoints, emails | Server tests pass |
| 2 | Move the popup's fields into the shared component | Popup unchanged; `create-competitions` and `modal-scroll` e2e pass |
| 3 | Public form and home button | A request can be sent from a phone |
| 4 | Requests section and Overview notice | Approve creates the meet |
| 5 | OpenAPI, role guides, `Server/MEMORY` and `Web/MEMORY`, settings files | `docs:openapi:check` passes |

## 9. Tests

**Server, `tests/integration/competition-requests.test.js`**
- A valid request is saved and each owner address is mailed once.
- Extra fields (`registeredTeams`, `admins`, `status`) are dropped.
- Bad dates, a missing apparatus, a past start date and a duplicate meet are refused.
- A failing email still saves the request.
- Approve creates one competition with the same details; approving twice still leaves one.
- Approve creates the Admin, or reuses an existing one, and that Admin sees only this meet.
- A failure part-way leaves the request pending, and a retry succeeds.
- Coaches, admins and visitors cannot list, approve or reject.

**Web**
- Unit: form checks and payload. The request form shows no admin list and no Year.
- E2e: send a request, approve it, then open the meet as the new Admin.
- `npm run audit:home` (41 devices), with `/host-competition` added to its first-screen list, plus the responsive and contrast audits on the new page.

## 10. Release

1. Set `COMPETITION_REQUEST_EMAILS` on both OCI servers and Render, and add it to `app.env.example`, `.env_example`, `render.yaml` and `mallakhamb-envcheck`.
2. Check that `FRONTEND_URL` on the servers is `https://www.mallakhambcompetition.com`, because the emailed links use it.
3. Deploy the server before the web app, and not on a competition day.
4. Send one real request, confirm both inboxes got it, then reject it.

**Rollback:** redeploy the previous version. Approved meets are ordinary competitions and keep working.

## 11. Left out on purpose

Editing a request before approval, organisers tracking a request online, file uploads, a hosting charge, and paying organisers directly. None was asked for, and each can be added later without redoing this work.
