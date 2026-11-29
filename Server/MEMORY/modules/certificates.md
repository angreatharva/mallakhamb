# Participation certificates

Spec: `docs/participation-certificates-plan.md` (rev 4). Built 2026-11-29 on
`feature/participation-certificates` (which merged `claude/email-send-log`:
the durable email counter the Email coaches desk reserves against).

## What it does

A player gets ONE participation certificate per meet, issued as soon as any of
their scores is PUBLIC (`utils/scoring/published-score.util`, the same rule as
the results board) and not marked absent. Gender, age group and apparatus come
from the ENTRY (`registeredTeams[].players[]`, apparatus `competition_1`),
frozen into `CertificateIssue.snapshot`. PDFs are never stored: rendered on
demand from the meet's CURRENT template + the snapshot.

Delivery: public `/certificates` page (filters: team, gender, age group,
apparatus, name; View / Download / ZIP ≤ 200), QR + A4 poster, coach
`/coach/certificates`, admin board. Coach emails are a MANUAL bulk send with
the Gmail daily limit shown first (partial send, Continue, optional
auto-continue after 07:00 IST).

## Files

| Path | Role |
|---|---|
| `models/CertificateTemplate.js` | one-page PDF (`+pdf`, select:false) + fields in PDF points; draft → verified (locked) |
| `models/CertificateMeet.js` | per-meet settings (own collection, not on Competition): enabled, template, `publicCode`, paused, `nextNumber` |
| `models/CertificateIssue.js` | unique {competition, player} = the once-only guarantee; snapshot; revoked; dryRun |
| `models/CertificateEmail.js` | one row per coach per Send; partial unique index = one `queued` row per (meet, coach) |
| `services/certificates/certificate-bindings.js` | THE catalogue of what a field can print (+ detector words per choice value) |
| `services/certificates/certificate-detector.js` | pdfjs-dist **3.x CommonJS** text layer → proposed fields (Name, Institution, Men's/Women's, Pole/Rope/Hanging) |
| `services/certificates/certificate-renderer.js` | pdf-lib + fontkit; fonts from `@fontsource/*` WOFF, ALWAYS `subset: true` |
| `services/certificates/certificate-template.service.js` | upload (PDF/PNG/JPEG sniffed, image → A4-wide page), save fields, preview, verify, duplicate |
| `services/certificates/certificate.service.js` | reconcile/issue, nudge (20 s debounce), heartbeat (5 min), lists, PDFs, ZIP (archiver 8 `ZipArchive`), QR/poster, revoke/correct |
| `services/certificates/certificate-mail.service.js` | Email coaches desk; reserves ONE slot per send via `emailService.ledger.reserve` |
| `routes/certificates.routes.js` | admin+SA mount (templates SA only), public router, coach routes |

Wiring: `bootstrap.js` (`certificateService`, `certificateMailService`,
`certificateTemplateService`; `withCertificates` puts `scoring.certificates.nudge`),
`ScoringService._afterScoreChange` nudges, `server.js` starts the heartbeat.

## Gotchas

- **Do not hook each lock path.** Four code paths publish scores; the reconciler
  reads what is public and issues what is missing. Idempotent; races end in a
  duplicate-key skip.
- `Competition.apparatusByGender` is `{competition_1: {Male: [...]}}` in real
  data (older meets: `{Male: [...]}`); the coverage warning reads both.
- Team names print **as entered** (title case turns "DSOM-A" into "Dsom-A").
- pdfjs-dist 4+ is ESM only → jest can't `require` it. Server pins **3.11.174**;
  the Web uses 4.x (lazy-loaded, editor only).
- CSP `img-src` has no `blob:` → the QR on the board is a data: URL.
- CORS must expose `Content-Disposition` (download file names) — done in security.middleware.
- `CERTIFICATES_MODE` = live (default) | dry-run (issued but hidden from the
  public; emails to `CERTIFICATES_DRYRUN_TO`) | off. Each meet also has its own switch (off by default).

## Tests

`tests/unit/services/certificates/certificate-core.test.js` (detector on the real
template fixture `tests/fixtures/certificates/encouragement-en-a4.pdf`, renderer, rules)
and `tests/integration/participation-certificates.test.js` (issuing rules, once-only
races, scope, revoke/correct, Email desk partial send + Continue + 429 + uncertain).
Web: `src/components/certificates/certificates.test.jsx`.
Local walk: launch configs `api-certs` (:5002, DB `mallakhamb_certs`, mail captured)
+ `web-certs` (:5179); seed with `setupApi.js --to=scores` using
`SEED_API_URL=http://localhost:5002/api PERF_BASE_URL=http://localhost:5002 SEED_SEASON_LEAD_DAYS=14`.
