/**
 * Completing a team's entry from a payment that Razorpay took.
 *
 * Two callers reach this, in either order or at the same moment: the coach's
 * browser (`CoachService.verifyTeamPaymentAndSubmit`) and the webhook
 * (`PaymentService.applyWebhook`). Both write the same thing, so whichever
 * comes second changes nothing.
 *
 * @module services/payment/team-payment
 */

const { ValidationError } = require('../../errors');
const {
  calculateTeamPaymentAmount,
  unpaidPlayers,
  paidEntriesAfterPayment,
  resolveFeeWindow,
} = require('../../config/payment.config');
const { paidAtFrom } = require('./razorpay.gateway');

/**
 * Check the amount and mark the registration paid and submitted.
 *
 * Priced against the moment the coach ACTUALLY PAID — Razorpay's own
 * `created_at`, not ours — because that is the instant the late-fee rule is
 * about; `new Date()` would price a slow retry by the day it was handled.
 *
 * The one case this cannot rescue: a checkout quoted at the regular price just
 * before the deadline and paid just after it. The amounts disagree and the
 * entry is refused; the webhook still records the money for the admin.
 *
 * Addressed by TEAM, never by array position — see
 * CompetitionRepository.updateRegistrationFields.
 *
 * @param {{competitionRepository: Object, logger?: Object}} deps
 * @param {Object} args
 * @param {Object} args.competition
 * @param {Object} args.registration - its registeredTeams entry
 * @param {Object} args.payment - Razorpay payment entity (amount in paise)
 * @param {string} args.orderId
 * @param {Object} [args.fields] - extra registration fields to set
 * @returns {Promise<{playerCount: number, feeWindow: Object}>}
 * @throws {ValidationError} when the amount is not what the squad owes, or the
 *   entry was withdrawn or submitted with another payment meanwhile
 */
async function completeTeamEntry({ competitionRepository, logger }, { competition, registration, payment, orderId, fields = {} }) {
  const { players, paidEntries } = registration;
  const paidAt = paidAtFrom(payment);
  const feeWindow = resolveFeeWindow(competition, paidAt);
  const expected = calculateTeamPaymentAmount(players, competition, paidAt, paidEntries) * 100; // paise

  if (payment.amount !== expected) {
    logger?.error?.('Payment amount mismatch', {
      expected,
      received: payment.amount,
      paymentId: payment.id,
      feePhase: feeWindow.phase,
      lateFeePerPlayer: feeWindow.lateFeePerPlayer,
    });
    throw new ValidationError('Payment verification failed: Amount mismatch');
  }

  const now = new Date();
  const saved = await competitionRepository.submitPaidRegistration(competition._id, registration.team, {
    isSubmitted: true,
    submittedAt: now,
    paymentStatus: 'completed',
    paymentGateway: 'razorpay',
    paymentId: payment.id,
    paymentOrderId: orderId,
    paymentVerifiedAt: now,
    paymentAmount: payment.amount / 100, // rupees, like every stored amount
    // Every player this payment covered is paid for: if the Super Admin
    // reopens the team, they are not charged again (owner, 2026-11-17).
    paidEntries: paidEntriesAfterPayment(players, paidEntries, competition, paidAt),
    ...fields,
  });
  if (!saved) {
    const latest = await competitionRepository.findById(competition._id);
    const entry = latest?.registeredTeams.find((rt) => String(rt.team) === String(registration.team));
    // The other caller may have applied this same payment: that is success.
    if (!entry || entry.paymentId !== payment.id) {
      throw new ValidationError(`Payment verification failed: the team ${entry ? 'was already submitted' : 'is no longer entered'}`);
    }
  }

  return { playerCount: unpaidPlayers(players, paidEntries).length, feeWindow };
}

/**
 * Write the Transaction for a Razorpay payment, once per payment id.
 *
 * The unique index on `metadata.razorpay_payment_id` answers 11000 when the
 * other caller recorded it first, which is success. Razorpay can also capture
 * a payment it first reported as failed; that row becomes the completed one,
 * and a completed row never goes back.
 *
 * @param {Object|null} transactionRepository
 * @param {Object} data - Transaction fields, with metadata.razorpay_payment_id
 */
async function recordPayment(transactionRepository, data) {
  if (!transactionRepository) return;
  try {
    await transactionRepository.create([data]);
  } catch (error) {
    if (error?.code !== 11000) throw error;
    if (data.paymentStatus === 'completed') {
      await transactionRepository.updateMany(
        { 'metadata.razorpay_payment_id': data.metadata.razorpay_payment_id, paymentStatus: { $ne: 'completed' } },
        data
      );
    }
  }
}

module.exports = { completeTeamEntry, recordPayment };
