# Judge panel without internet: case study and plan

Status: 2026-12-29, revision 2 (owner's direction: the Senior Judge opens a hotspot, the others join, the panel continues).
Phase 0 is built, not deployed. Everything else is PLAN ONLY.
Sections 3 and 4 describe master `f54329c`, before Phase 0.

## 1. The answer

**Yes, the hotspot idea works, with one addition: a small Android app on the phone that opens the hotspot.**

A hotspot only connects the phones to each other. Something on that network must also hold the panel's marks, and a web page cannot do that: a browser can open pages but cannot *be* the server other phones connect to. An app can.

- **One phone needs the app** (the "host", normally the Senior Judge's, Android).
- **The other six install nothing.** They scan a QR code and judge in their normal browser, Android or iPhone.
- When the internet returns, the host sends the results to the cloud.

## 2. What "network down" can mean

| Failure | Covered? |
|---|---|
| A. Venue internet or mobile signal fails | **Yes** |
| B. Our cloud server is down | **Yes**, same as A |
| C. One phone loses connection for a moment | Yes, Phase 0 |
| D. Venue Wi-Fi router or power dies | **Yes**: the hotspot needs neither |
| E. The host phone dies | Another Android phone with the app takes over (section 7) |

## 3. How the panel uses the network today

| Seat / action | If the internet is down today |
|---|---|
| Judge enters marks | Works; marks are saved on the phone as typed |
| Judge presses Submit | **Stops.** Marks stay on screen, the judge must retry |
| Senior Judge reviews the panel | **Stops.** Other judges' marks never arrive |
| Senior Judge presses Final Submit | **Stops.** The server locks *the marks it holds*, not the phone's copy |
| Time Keeper stops the clock | Stopwatch works, **the time is not delivered** |
| Scorer's sheet, Lock & Submit | **Stops** |
| Opening the next athlete, or refreshing | **Stops**; a refresh shows the browser's error page |

Final Submit is why saving marks on each phone is not enough. One shared place must hold the whole panel's marks. In this plan that place is the host phone.

## 4. Case study: one panel, one outage

*An invented scenario. The behaviour comes from the code.*

Under 14 boys, Pole: 5 evaluation judges, a Time Keeper and a Scorer, each on their own phone. The internet fails at **11:20**, just after athlete 7, and returns at **12:05**. About 15 athletes were due in that time.

| Time | Today | With the host phone |
|---|---|---|
| 11:20 | Two slips reached the server, three show an error | Same |
| 11:21 | Everyone waits | The Senior Judge taps **Continue offline**. The app opens the hotspot and shows the QR codes |
| 11:22–11:25 | Everyone waits | Six people scan and land on their own seat. The three unsent slips for athlete 7 are entered again |
| 11:25 | Meet stopped, or on paper | Senior Judge sees 5 of 5, checks tolerance, finalises. Athlete 8 starts |
| 11:25–12:05 | Meet stopped, or on paper | About 13 athletes judged normally |
| 12:05 | Resume, or type paper slips in | The app uploads the results; the public site catches up |
| **Lost** | **About 45 minutes** | **About 5 minutes** (an estimate, to be measured in rehearsal) |

The five minutes is the price of switching *during* the meet. A panel that starts its session on the hotspot loses nothing.

## 5. Options compared

| Option | Who installs what | Verdict |
|---|---|---|
| 1. **Hotspot + host app on one Android phone** | One phone per panel | **Recommended**: it is the owner's idea, needs no router, laptop or signal |
| 2. Laptop at the venue running the full server | One laptop + router per venue | Strongest for a big meet with many panels; more kit and someone to run it. Keep as a later step |
| 3. Hotspot, website only, phones linked browser to browser | Nothing | Reject: every judge pairs by scanning codes in both directions, and the panel stops if the Senior Judge's screen locks |
| 4. Marks saved on each phone, sent later | Nothing | Reject: no panel review, no tolerance check |
| 5. Backup SIM router | Router per venue | Useful as well; cannot help where no network has signal |

**Why Android for the host.** Android lets an app run a small web server in the background and open a local hotspot that needs no SIM or internet ([example project](https://github.com/aarav-gi/LocalDrop)). iPhones are expected to be unsuitable: background apps are normally suspended, and reports say the hotspot switch is greyed out when mobile data is off ([guide](https://mobilehotspot.app/blog/how-to-enable-personal-hotspot-iphone)). If the Senior Judge has an iPhone, any other panel member's Android phone can host; they keep their own seat.

**Size.** A typical Android hotspot allows about [10 devices](https://www.qrispy.com/blog/how-many-devices-can-share-an-iphone-or-android-hotspot/). A panel needs 6 besides the host. So: **one hotspot per panel**, not one per venue.

## 6. The design

```mermaid
flowchart LR
  subgraph Hotspot["Hotspot (no internet needed)"]
    J[Judges 1-4, browser] --> H
    T[Time Keeper, browser] --> H
    S[Scorer, browser] --> H
    H["Host phone: Senior Judge + app<br/>holds all marks"]
  end
  H -. "keeps a copy while online" .- C[Cloud]
  H -. "uploads when online again" .-> C
```

### 6.1 Steps for the panel

1. **Before the session (online).** The Senior Judge opens the app and signs in. It downloads the panel: athletes, running order, seats and marks so far, and keeps that copy fresh while online. **Without this step the phone cannot host**, so the app shows a clear "Ready for offline" sign.
2. **Internet drops.** The Senior Judge taps **Continue offline**.
3. **Others join.** QR 1 joins the hotspot. QR 2 opens the judging page. Each person picks their name; the Senior Judge confirms each one on the host.
4. **Judging continues** on the same screens: slips, panel review, tolerance, stopwatch, Scorer's sheet, Final Submit.
5. **Internet returns.** The Senior Judge taps **Send results**. Everyone goes back to the normal website.

### 6.2 What the app is

- Our existing judge screens and COP scoring rules, already in JavaScript, packed inside an Android app, plus a small server that answers only the calls those screens make.
- It is **not** the whole system: no registration, payments, email or admin screens.
- The server-side rules that protect scores must be repeated in it: a judge writes only their own slip, 3 edits per slip, Final Submit uses stored marks, the panel size comes from the seats. The same tests must run against both servers so they cannot drift apart.

### 6.3 Sending results back safely

The cloud cannot be told "this panel is offline", because the internet is already gone. A judge whose own mobile data still works could keep using the website. So the upload checks each athlete:

| Cloud has for this athlete | Result |
|---|---|
| Nothing, or the same marks | Accepted |
| Some slips, none different | Missing slips are added |
| Different marks, or already final | **Not overwritten.** An admin sees both and chooses |

- Only this panel's apparatus is touched. One stored sheet can hold several apparatus, so the upload adds rows and never replaces the sheet.
- Uploading twice changes nothing.
- Uploaded results are marked "judged offline" in History with the host's name.
- Results stay on the host until the cloud confirms them.
- The upload must still work after the meet's closing time (05:29 next morning in India).

### 6.4 Known limits

- **Phones may leave the hotspot.** Many Android phones drop a Wi-Fi that has no internet and go to mobile data. Judges turn mobile data off or tap "stay connected". This is the biggest risk and is tested first.
- **The hotspot page is plain HTTP**, so the Time Keeper's "keep the screen on" feature will not work there. The Time Keeper sets a longer screen timeout.
- **Unsent marks do not move across.** The hotspot page is a different address, so the slip a judge had not yet submitted is typed again.
- **Newer Android versions** add a permission for apps that accept local connections ([article on Android 17](https://dev.to/superfunicular/will-android-17-block-your-apps-local-web-server-accesslocalnetwork-for-phones-that-accept-318l)). To be checked on real phones.
- Public results, the admin's screen and other panels do not see this panel until it uploads.
- Starting Competition II/III needs every panel's results, so all of them must have uploaded first.

### 6.5 Security

- The hotspot has a password, inside the QR code. A person joins a seat only after the host confirms.
- The host holds one panel: names, age groups and seats. No passwords, payment keys or contact details.
- The panel's data is deleted from the phone after the cloud confirms the upload.

## 7. If something breaks

| Event | Action |
|---|---|
| A judge's phone dies | Another phone scans the QR; the host confirms the seat; submitted slips are still there |
| The host phone dies | The host keeps a running copy on the Scorer's page. Another Android phone with the app loads it and hosts |
| The hotspot will not start | Join any Wi-Fi router, even one without internet; the app works the same |
| Everything fails | Paper slips, typed in afterwards |

**Kit per panel:** the host phone on a charger or power bank, and one spare Android phone with the app.

## 8. Phases

**Phase 0: weak-connection fixes. BUILT 2026-12-29**
- The Scorer's sheet catches up after a drop, a time shows "sent" only when the Scorer's sheet has it, and Submit gives up after 15 seconds and says "Not saved".

**Phase 1: prove the hotspot (small throw-away app)**
- One Android phone opens a hotspot and serves a test page with a live counter.
- *Done when:* six real phones, Android and iPhone, stay connected for 60 minutes with no internet, including screens locking and unlocking. **If they will not stay connected, stop here** and use the laptop option.

**Phase 2: the panel on the host phone**
- Download the panel, seats by QR, judging screens, scoring rules.
- *Done when:* the same scoring tests pass against the cloud server and the host, and a full 5-judge category gives identical results on both.

**Phase 3: upload**
- The three cases in 6.3, "judged offline" in History, and an admin screen for differing marks.
- *Done when:* tests cover an upload sent twice, one cut off halfway, and marks that differ from the cloud.

**Phase 4: takeover, guide, rehearsal**
- Host takeover from the Scorer's copy, a one-page guide, then a practice meet where the internet is switched off mid-panel.

Phases 2 and 3 are released together: never let a panel judge offline without a way to send the results.

## 9. Left out on purpose

- Registration, payments and email offline: they need outside services.
- Several panels on one hotspot: device limits, and one phone's failure would stop them all.
- An iPhone host app.
- Automatic switching when the internet drops. The Senior Judge decides, so nobody is moved by a five-second glitch.

## 10. Decisions for the owner

| # | Question | Recommendation |
|---|---|---|
| D1 | Does every panel have at least one Android phone? | Needed. Otherwise the organiser brings one per panel |
| D2 | Who may host? | The Senior Judge first; the Scorer as backup |
| D3 | How is the app installed? | Direct download link for the trial; Play Store later |
| D4 | Marks differ between cloud and host: who decides? | The meet's admin, with the Senior Judge |
| D5 | May a panel start on the hotspot, before any outage? | Yes, where the venue is known to have bad signal |
