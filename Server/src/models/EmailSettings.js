/**
 * Email sending settings, one document per sending account (`_id` 'main';
 * a 'bulk' account gets its own when it exists). Plan §2A.5 / §5.5.
 *
 * - `dailyLimit`: what the Gmail account may send in a rolling 24 h (500 for a
 *   personal account). The Super Admin can change it.
 * - `reserve`: kept back for password resets and other transactional mail;
 *   bulk sends (certificates) may only use `dailyLimit - reserve`.
 * - `quotaExhaustedUntil`: set when Gmail refuses with 429. Shared, so a refusal
 *   seen on one VM pauses sending on the other VM and on Render too.
 * - `reservingUntil`: a short lease that serialises EmailLedger.reserve() calls
 *   across processes, so reservations can never overshoot the limit together.
 *
 * @module models/EmailSettings
 */

const mongoose = require('mongoose');

const DEFAULTS = Object.freeze({ dailyLimit: 500, reserve: 100 });

const emailSettingsSchema = new mongoose.Schema({
  _id: { type: String, default: 'main' },
  dailyLimit: { type: Number, default: DEFAULTS.dailyLimit, min: 1, max: 100000 },
  reserve: { type: Number, default: DEFAULTS.reserve, min: 0 },
  quotaExhaustedUntil: { type: Date, default: null },
  reservingUntil: { type: Date, default: null },
  reservingBy: { type: String, default: null },
  updatedAt: { type: Date, default: null },
  updatedBy: { type: String, default: null },
}, { versionKey: false, collection: 'emailsettings' });

module.exports = mongoose.model('EmailSettings', emailSettingsSchema);
module.exports.DEFAULTS = DEFAULTS;
