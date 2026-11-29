/**
 * The "Email coaches" desk (docs/participation-certificates-plan.md §2A.5, §5.3):
 * one row per coach per press of Send. Nothing is emailed without an Admin or
 * the Super Admin pressing Send; rows the day's Gmail allowance could not cover
 * stay `queued` (carriedOver) until someone presses Continue — or, when the
 * batch was sent with "continue automatically", until the heartbeat finds room.
 *
 * Statuses:
 *   queued     waiting for room in the daily limit
 *   sending    claimed by a sender (lease), request in flight
 *   sent       Gmail accepted it
 *   failed     Gmail refused it (shown, "Retry failed" re-queues)
 *   uncertain  the process died after the request left; never auto-resent
 *   cancelled  an admin removed it from the queue
 *
 * A partial unique index allows at most ONE queued row per (meet, coach), so a
 * coach can't be queued twice by two admins.
 *
 * @module models/CertificateEmail
 */

const mongoose = require('mongoose');

const STATUSES = ['queued', 'sending', 'sent', 'failed', 'uncertain', 'cancelled'];

const certificateEmailSchema = new mongoose.Schema({
  competition: { type: mongoose.Schema.Types.ObjectId, ref: 'Competition', required: true },
  batch: { type: String, required: true },
  coach: { type: mongoose.Schema.Types.ObjectId, ref: 'Coach', required: true },
  team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', default: null },
  teamName: { type: String, default: '' },
  coachName: { type: String, default: '' },
  email: { type: String, required: true },
  status: { type: String, enum: STATUSES, default: 'queued' },
  autoContinue: { type: Boolean, default: false },
  carriedOver: { type: Boolean, default: false },
  certificatesIncluded: { type: Number, default: 0 },
  attempts: { type: Number, default: 0 },
  lastError: { type: String, default: null },
  leaseUntil: { type: Date, default: null },
  messageId: { type: String, default: null },
  queuedAt: { type: Date, default: Date.now },
  sentAt: { type: Date, default: null },
  createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  createdByName: { type: String, default: null },
  dryRun: { type: Boolean, default: false },
}, { timestamps: true });

certificateEmailSchema.index(
  { competition: 1, coach: 1 },
  { unique: true, partialFilterExpression: { status: 'queued' }, name: 'one_queued_per_coach' }
);
certificateEmailSchema.index({ competition: 1, status: 1, queuedAt: 1 });
certificateEmailSchema.index({ status: 1, autoContinue: 1, queuedAt: 1 });
certificateEmailSchema.index({ competition: 1, coach: 1, sentAt: -1 });

module.exports = mongoose.model('CertificateEmail', certificateEmailSchema);
module.exports.STATUSES = STATUSES;
