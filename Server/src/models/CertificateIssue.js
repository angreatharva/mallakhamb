/**
 * One issued participation certificate: one row per (meet, player), ever
 * (docs/participation-certificates-plan.md §5.1, owner rule "only once").
 *
 * The unique index on {competition, player} IS the once-only guarantee: two
 * reconcilers racing the same player both insert, one wins, the other gets a
 * duplicate-key error and moves on. Competition II / III publishes find the
 * row already there.
 *
 * `snapshot` freezes what is printed (from the ENTRY: gender, age group and
 * apparatus, owner 2026-11-29) at the moment of issue, so a later rename or
 * entry edit never changes a certificate already out. The Super Admin can
 * correct a snapshot (a typo) from the board; the same link then serves the
 * corrected PDF. The PDF itself is never stored — it is rebuilt from the
 * template and this snapshot on every download.
 *
 * @module models/CertificateIssue
 */

const mongoose = require('mongoose');

const certificateIssueSchema = new mongoose.Schema({
  competition: { type: mongoose.Schema.Types.ObjectId, ref: 'Competition', required: true },
  player: { type: mongoose.Schema.Types.ObjectId, ref: 'Player', required: true },
  team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', required: true },
  coach: { type: mongoose.Schema.Types.ObjectId, ref: 'Coach', required: true },
  template: { type: mongoose.Schema.Types.ObjectId, ref: 'CertificateTemplate', required: true },
  number: { type: String, required: true },
  status: { type: String, enum: ['issued', 'revoked'], default: 'issued' },
  snapshot: {
    fullName: { type: String, required: true },
    firstName: { type: String, default: '' },
    lastName: { type: String, default: '' },
    teamName: { type: String, default: '' },
    coachName: { type: String, default: '' },
    gender: { type: String, default: '' },
    ageGroup: { type: String, default: '' },
    ageGroupLabel: { type: String, default: '' },
    apparatus: { type: [String], default: [] },
  },
  issuedAt: { type: Date, default: Date.now },
  downloads: { type: Number, default: 0 },
  lastDownloadedAt: { type: Date, default: null },
  revokedAt: { type: Date, default: null },
  revokedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  revokedReason: { type: String, default: null },
  correctedAt: { type: Date, default: null },
  /** Set when the row was made while CERTIFICATES_MODE was dry-run. */
  dryRun: { type: Boolean, default: false },
}, { timestamps: true });

certificateIssueSchema.index({ competition: 1, player: 1 }, { unique: true });
certificateIssueSchema.index({ competition: 1, status: 1, 'snapshot.teamName': 1, 'snapshot.fullName': 1 });
certificateIssueSchema.index({ competition: 1, coach: 1, status: 1 });

module.exports = mongoose.model('CertificateIssue', certificateIssueSchema);
