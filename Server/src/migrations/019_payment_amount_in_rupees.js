/**
 * 019 — `registeredTeams.paymentAmount` in rupees.
 *
 * The coach's verify-and-submit stored Razorpay's amount as it came, in paise,
 * while the webhook and every Transaction store rupees — so the walk-in desk
 * showed 100 times what the team paid.
 *
 * Only an entry whose own Transaction (same Razorpay payment id) is for exactly
 * a hundredth of it is changed, so nothing is guessed and re-running is harmless.
 */

const Competition = require('../models/Competition');
const Transaction = require('../models/Transaction');

async function up() {
  let fixed = 0;
  const meets = await Competition.collection
    .find({ 'registeredTeams.paymentAmount': { $gt: 0 } }, { projection: { registeredTeams: 1 } })
    .toArray();

  for (const meet of meets) {
    for (const entry of meet.registeredTeams) {
      if (!entry.paymentId || !(entry.paymentAmount > 0)) continue;
      const paid = await Transaction.collection.findOne({
        'metadata.razorpay_payment_id': entry.paymentId,
        paymentStatus: 'completed',
      });
      if (!paid || paid.amount * 100 !== entry.paymentAmount) continue;
      await Competition.collection.updateOne(
        { _id: meet._id },
        { $set: { 'registeredTeams.$[r].paymentAmount': paid.amount } },
        { arrayFilters: [{ 'r.team': entry.team, 'r.paymentId': entry.paymentId, 'r.paymentAmount': entry.paymentAmount }] }
      );
      fixed += 1;
    }
  }
  console.log(`019: ${fixed} payment amount(s) changed from paise to rupees`);
}

/** Nothing to restore: paise was never the intended unit. */
async function down() {}

module.exports = { up, down };
