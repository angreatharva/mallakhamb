/**
 * One tiny row per email send attempt (docs/participation-certificates-plan.md
 * §2A.5 "Prerequisite found", §5.5).
 *
 * The Gmail account's daily limit is a rolling 24 hours shared by everything
 * the app sends, on every VM and on Render. Counting in memory reset to 0 on
 * every restart, deploy and failover, so the number on the Help Desk banner
 * was wrong exactly when it mattered. These rows are the durable count:
 * `sent` rows in the last 24 h are what Gmail has counted against the account.
 *
 * - `reserved`: a slot held by EmailLedger.reserve() for a send about to happen
 *   (the certificates desk). Counted like `sent` so two admins can't overshoot.
 * - `refused_quota`: not sent because the limit was reached (Gmail said 429,
 *   or the shared "limit reached" flag was up). Not counted.
 *
 * Rows expire 48 h after `at` (TTL), twice the window, so "frees up" times and
 * yesterday's split stay readable. Never holds an address or any content.
 *
 * @module models/EmailSendLog
 */

const mongoose = require('mongoose');

const KINDS = Object.freeze([
  'password_reset', 'password_changed', 'email_change', 'player_id', 'level_team', 'qualifiers', 'certificates', 'other',
]);
const OUTCOMES = Object.freeze(['reserved', 'sent', 'failed', 'refused_quota']);
const ACCOUNTS = Object.freeze(['main', 'bulk']);
const TTL_SECONDS = 48 * 60 * 60;

const emailSendLogSchema = new mongoose.Schema({
  at: { type: Date, required: true, default: Date.now },
  kind: { type: String, enum: KINDS, default: 'other' },
  account: { type: String, enum: ACCOUNTS, default: 'main' },
  competition: { type: mongoose.Schema.Types.ObjectId, default: null },
  outcome: { type: String, enum: OUTCOMES, required: true },
}, { versionKey: false, collection: 'emailsendlogs' });

// The TTL index is also the plain `at` index the window count uses.
emailSendLogSchema.index({ at: 1 }, { expireAfterSeconds: TTL_SECONDS });
emailSendLogSchema.index({ account: 1, outcome: 1, at: 1 });
emailSendLogSchema.index({ kind: 1, at: 1 });

module.exports = mongoose.model('EmailSendLog', emailSendLogSchema);
module.exports.KINDS = KINDS;
module.exports.OUTCOMES = OUTCOMES;
module.exports.ACCOUNTS = ACCOUNTS;
module.exports.TTL_SECONDS = TTL_SECONDS;
