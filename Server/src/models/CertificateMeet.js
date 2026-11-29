/**
 * Per-meet certificate settings (docs/participation-certificates-plan.md §3, §2A.4).
 *
 * Kept in its own collection rather than on `Competition`: the competition
 * document is cached, projected and written by many paths (embedded
 * registeredTeams), and none of them needs to know about certificates. One row
 * per meet, created the first time the Super Admin opens the meet's
 * certificate settings.
 *
 * - `publicCode` is the short code in the public link and the QR
 *   (`/certificates?c=<code>`), unique across meets.
 * - `nextNumber` hands out certificate numbers (`<CODE>-0001`) atomically.
 * - `paused` hides the meet from the public page and stops issuing; nothing
 *   already issued is lost.
 *
 * @module models/CertificateMeet
 */

const mongoose = require('mongoose');

const certificateMeetSchema = new mongoose.Schema({
  competition: { type: mongoose.Schema.Types.ObjectId, ref: 'Competition', required: true },
  enabled: { type: Boolean, default: false },
  template: { type: mongoose.Schema.Types.ObjectId, ref: 'CertificateTemplate', default: null },
  publicCode: { type: String, required: true, lowercase: true, trim: true, match: /^[a-z0-9-]{3,24}$/ },
  paused: { type: Boolean, default: false },
  nextNumber: { type: Number, default: 1 },
  enabledAt: { type: Date, default: null },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  /** Last time the reconciler ran for this meet (shown on the board). */
  reconciledAt: { type: Date, default: null },
}, { timestamps: true });

certificateMeetSchema.index({ competition: 1 }, { unique: true });
certificateMeetSchema.index({ publicCode: 1 }, { unique: true });
certificateMeetSchema.index({ enabled: 1 });

module.exports = mongoose.model('CertificateMeet', certificateMeetSchema);
