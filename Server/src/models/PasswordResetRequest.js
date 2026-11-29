/**
 * One row per reset code (forgot password) or email-change code, for the
 * Password Help Desk (docs/participation-certificates-plan.md, Part B).
 *
 * The account itself keeps only the code's HASH (security audit 2026-10-31,
 * H3). This row keeps an ENCRYPTED copy (utils/security/data-encryption.util,
 * AES-256-GCM) so a Super Admin or an Admin in scope can read it out at the
 * desk when Gmail cannot deliver it. That copy is wiped the moment the code is
 * used, replaced, burnt by wrong guesses, or expires; it is never stored in
 * plain text and never selected unless a query asks for `+codeEncrypted`.
 *
 * The row itself is deleted by a TTL index seven days after the code expired,
 * so History keeps the "who saw whose code" record and this keeps the list.
 *
 * @module models/PasswordResetRequest
 */

const mongoose = require('mongoose');

const KINDS = ['password_reset', 'email_change'];
const ACCOUNT_TYPES = ['player', 'coach', 'admin', 'judge'];
/**
 * sent / failed / held_quota (Gmail's daily limit reached) / no_email (the
 * account has no address, e.g. a player registered without one) / desk (made
 * at the Help Desk, never emailed) / pending (send still running).
 */
const DELIVERY = ['pending', 'sent', 'failed', 'held_quota', 'no_email', 'desk'];
const CLOSED = ['used', 'expired', 'superseded', 'too_many_guesses', 'cancelled'];

const ROW_LIFETIME_AFTER_EXPIRY_S = 7 * 24 * 60 * 60;

const passwordResetRequestSchema = new mongoose.Schema({
  kind: { type: String, enum: KINDS, required: true },
  accountType: { type: String, enum: ACCOUNT_TYPES, required: true },
  account: { type: mongoose.Schema.Types.ObjectId, required: true },
  /** For an admin account: its role, so the owner's own requests stay hidden. */
  accountRole: { type: String, default: null },
  name: { type: String, default: '' },
  /** What the person signs in with: email, or Player ID for a player. */
  login: { type: String, default: null },
  /** Where the code was (or would have been) mailed. */
  sentTo: { type: String, default: null },
  requestedAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true },
  codeEncrypted: { type: String, default: null, select: false },
  delivery: { type: String, enum: DELIVERY, default: 'pending' },
  source: { type: String, enum: ['self', 'helpdesk'], default: 'self' },
  issuedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  usedAt: { type: Date, default: null },
  closedAt: { type: Date, default: null },
  closedReason: { type: String, enum: [...CLOSED, null], default: null },
  revealedBy: [{
    _id: false,
    admin: { type: mongoose.Schema.Types.ObjectId, required: true },
    name: { type: String, default: null },
    at: { type: Date, default: Date.now },
  }],
}, { timestamps: false });

passwordResetRequestSchema.index({ expiresAt: 1 }, { expireAfterSeconds: ROW_LIFETIME_AFTER_EXPIRY_S });
passwordResetRequestSchema.index({ requestedAt: -1 });
passwordResetRequestSchema.index({ account: 1, accountType: 1, kind: 1, closedAt: 1 });
passwordResetRequestSchema.index({ 'revealedBy.admin': 1, 'revealedBy.at': -1 });

const PasswordResetRequest = mongoose.model('PasswordResetRequest', passwordResetRequestSchema);

module.exports = PasswordResetRequest;
module.exports.KINDS = KINDS;
module.exports.DELIVERY = DELIVERY;
module.exports.ROW_LIFETIME_AFTER_EXPIRY_S = ROW_LIFETIME_AFTER_EXPIRY_S;
