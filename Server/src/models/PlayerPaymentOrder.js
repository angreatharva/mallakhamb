const mongoose = require('mongoose');

/**
 * A Razorpay order for ONE player the Super Admin is adding, saved before they
 * can pay. The player does not exist until the money arrives, so without this
 * the webhook could not finish the job when the browser never comes back.
 *
 * `details` is the whole form, encrypted (data-encryption.util): it holds a
 * child's personal details and a password. Deleted once the player is added,
 * and by the TTL when the checkout was abandoned.
 */
const TTL_SECONDS = 7 * 24 * 60 * 60;

const playerPaymentOrderSchema = new mongoose.Schema({
  orderId: { type: String, required: true, unique: true },
  superAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
  competition: { type: mongoose.Schema.Types.ObjectId, ref: 'Competition', required: true },
  team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', required: true },
  details: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
});

playerPaymentOrderSchema.index({ createdAt: 1 }, { expireAfterSeconds: TTL_SECONDS });

module.exports = mongoose.model('PlayerPaymentOrder', playerPaymentOrderSchema);
