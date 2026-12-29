---
doc: modules/payment
covers:
  - src/services/payment/**
read_when: "changing the Razorpay gateway or webhook reconciliation"
depends_on: [09-PAYMENTS]
verified_against_commit: decb4c0
last_verified: 2026-12-22
---

Full detail (both Razorpay flows, the gateway's shared primitives, the
webhook's separate HMAC scheme, the idempotency gap) lives in
[09-PAYMENTS.md](../09-PAYMENTS.md) — this is a pointer entry so
`services/payment/` has its own module doc per the directory-per-module
convention.

## Files

| File | Role |
|---|---|
| `src/services/payment/payment.service.js` | Webhook reconciliation only (`reconcileWebhook` → `applyWebhook`) — not order creation. Verifies with `RAZORPAY_WEBHOOK_SECRET` (falls back to the key secret, warning once); 5th constructor arg `metrics` counts deliveries by outcome |
| `src/services/payment/team-payment.js` | Completing a team's entry from a payment and recording its Transaction — shared by the webhook and the coach's verify |
| `src/services/payment/razorpay.gateway.js` | Shared pure-function primitives (signature verify, fetch, receipt building) used by `coach.service.js` and `super-admin.service.js` |
| `src/config/payment.config.js` | Fee-window resolution, fee calculation, discount logic — see [09-PAYMENTS.md](../09-PAYMENTS.md) |

## One fact worth repeating here

There are **two separate HMAC schemes** in this codebase, easy to
conflate: the client-callback scheme (`order_id|payment_id`, keyed by the API
**key secret**, in `razorpay.gateway.js`) and the webhook scheme (whole raw
body, keyed by the **webhook secret**, in `payment.service.js`). Don't assume
"signature verification" means the same code path, or the same secret, in both
places.

## Since the last pass (2026-11-11, against `f5465b4`)

- Verify needs matching order notes and refuses a reused payment id.
  Manual ledger lines exist. See [09-PAYMENTS.md](../09-PAYMENTS.md).

## Since the last pass (2026-12-22, against `decb4c0`)

- **Finals and reopened teams** (`80f2927`, migration 018). Competition II is one "All ages" final per gender again: top 2 of every age group by the sum of all apparatus, no team cap (Comp III unchanged: top 10 per apparatus + age group, max 2 per team). `Competition.perAgeGroupFinals` keeps started per-age finals readable. Finals run player-wise: `PerformanceOrder.athleteOrder` is one flat order; `PUT /lots/players` without `teamId` re-sequences it; team orders are refused for II/III. `registeredTeams.paidEntries` records who paid (Razorpay verify, discount code, SA add-player, SA reopen stamps the squad); the fee skips paid players, and `POST /api/coaches/payments/resubmit` relocks with nothing new to pay. Edit My Score shows one edit fewer than allowed ("2 of 2"); kept marks show two decimals.
- **Replacement takes a paid place** (`68b9caa`): a team pays for PLACES. A player removed after payment leaves a paid place the next new player takes free (no apparatus difference charged); on payment/resubmit the vacated entry moves to the newcomer; only places nobody took show as non-refundable. Server `payment.config` and Web `competitionFee.js` kept in step (sync test).
- **₹0 meets** (`215c8a0`): Razorpay refuses a ₹0 order, so `resubmitPaidTeam` also takes a never-paid team whose total is ₹0 inside the registration window; Coach Payment and the desk pay step (v1 + v2) route to it.
