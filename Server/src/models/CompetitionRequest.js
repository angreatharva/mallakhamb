const mongoose = require('mongoose');

/**
 * An organiser's request to run their meet on this software, sent from the
 * public /host-competition page (docs/competition-requests-plan.md).
 *
 * `competition` holds the details already checked by the same rules as the
 * Super Admin's Create Competition, so approving needs no retyping. The
 * competition created on approval takes THIS document's `_id`; that is what
 * makes approving twice harmless.
 */
const STATUSES = ['pending', 'approved', 'rejected'];

const competitionRequestSchema = new mongoose.Schema({
  requester: {
    name: { type: String, required: true },
    organisation: { type: String, required: true },
    // Typed by a visitor and not verified: nothing is mailed to it until the Super Admin decides.
    email: { type: String, required: true, lowercase: true },
    phone: { type: String, required: true },
    message: { type: String, default: '' },
  },
  competition: { type: mongoose.Schema.Types.Mixed, required: true },
  status: { type: String, enum: STATUSES, default: 'pending' },
  decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  decidedAt: { type: Date, default: null },
  rejectReason: { type: String, default: null },
}, { timestamps: true });

competitionRequestSchema.index({ status: 1, createdAt: -1 });
competitionRequestSchema.index({ createdAt: -1 });

module.exports = mongoose.model('CompetitionRequest', competitionRequestSchema);
