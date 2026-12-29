const crypto = require('crypto');
const mongoose = require('mongoose');
const { ValidationError, AuthenticationError } = require('../../errors');
const { noopMetrics } = require('../../infrastructure/prometheus/registry');
const { fetchOrder } = require('./razorpay.gateway');
const { completeTeamEntry, recordPayment } = require('./team-payment');

class PaymentService {
  constructor(config, logger, transactionRepository = null, competitionRepository = null, metrics = noopMetrics, superAdminService = null) {
    this.config = config;
    this.logger = logger;
    this.transactionRepository = transactionRepository;
    this.competitionRepository = competitionRepository;
    this.metrics = metrics || noopMetrics;
    this.superAdminService = superAdminService;
  }

  /**
   * Check a webhook's X-Razorpay-Signature.
   *
   * Razorpay signs webhook bodies with the secret entered in its dashboard
   * (Settings → Webhooks), which is NOT the API key secret — that one signs the
   * checkout callback (razorpay.gateway.js verifyPaymentSignature). This used
   * to read only the key secret, so webhooks verified only if someone had typed
   * the key secret into the webhook form (deploy/COMMON.md F4).
   *
   * RAZORPAY_WEBHOOK_SECRET is used when set. Unset, the key secret still
   * works as before, with a one-time warning, so an existing deployment keeps
   * reconciling until the webhook secret is configured.
   */
  verifySignature(rawBody, signature) {
    const webhookSecret = this.config.get('razorpay.webhookSecret');
    let secret = webhookSecret;
    if (!secret) {
      secret = this.config.get('razorpay.keySecret');
      if (secret && !this.warnedKeySecretFallback) {
        this.warnedKeySecretFallback = true;
        this.logger.warn('RAZORPAY_WEBHOOK_SECRET is not set: verifying webhooks with the key secret. Set the webhook secret from Razorpay → Webhooks.');
      }
    }
    if (!secret) throw new ValidationError('Razorpay secret is not configured');
    if (!signature) throw new AuthenticationError('Missing Razorpay signature');

    const computed = crypto
      .createHmac('sha256', secret)
      .update(rawBody || '')
      .digest('hex');

    // Use timing-safe comparison to prevent timing attacks
    const computedBuffer = Buffer.from(computed);
    const signatureBuffer = Buffer.from(signature);
    
    // Guard against length mismatch to avoid timingSafeEqual throwing
    if (computedBuffer.length !== signatureBuffer.length) {
      return false;
    }
    
    return crypto.timingSafeEqual(computedBuffer, signatureBuffer);
  }

  /**
   * Apply a Razorpay webhook, counting every delivery by outcome for
   * mallakhamb_payment_webhooks_total:
   *   processed          — the payment was applied to its registration, or was already
   *   ignored            — a valid delivery with nothing to apply (unhandled
   *                        event, or no matching order)
   *   rejected_signature — missing or wrong signature
   *   error              — anything else, including a missing webhook secret
   */
  async reconcileWebhook(rawBody, signature, payload) {
    try {
      const result = await this.applyWebhook(rawBody, signature, payload);
      this.metrics.business.paymentWebhook(payload?.event, result?.processed ? 'processed' : 'ignored');
      return result;
    } catch (error) {
      this.metrics.business.paymentWebhook(
        payload?.event,
        error instanceof AuthenticationError ? 'rejected_signature' : 'error'
      );
      throw error;
    }
  }

  async applyWebhook(rawBody, signature, payload) {
    if (!this.verifySignature(rawBody, signature)) {
      throw new AuthenticationError('Invalid Razorpay webhook signature');
    }

    // Extract event and order_id from payload
    const event = payload?.event;
    const orderId = payload?.payload?.payment?.entity?.order_id;

    // Only handle payment.captured and payment.failed events
    if (event !== 'payment.captured' && event !== 'payment.failed') {
      this.logger.info('Webhook event ignored', { event });
      return { processed: false, message: 'Webhook event ignored' };
    }

    if (!orderId) {
      this.logger.warn('Webhook carried no order id', { event });
      return { processed: false, message: 'No matching order found' };
    }

    if (!this.competitionRepository) {
      this.logger.error('Competition repository not available for webhook processing');
      return { processed: false, message: 'No matching order found' };
    }

    const payment = payload.payload.payment.entity;
    const competition = await this.competitionRepository.findOne({ 'registeredTeams.paymentOrders.orderId': orderId });
    const ofOrder = (rt) => rt.paymentOrders?.find((o) => o.orderId === orderId);
    const registration = competition?.registeredTeams.find(ofOrder);

    const captured = event === 'payment.captured';
    if (!registration) {
      // Not a team's order: perhaps the Super Admin adding one player.
      if (captured && await this.superAdminService?.completePlayerPayment(payment)) return { processed: true };
      if (captured && await this.recordUnmatchedPayment(payment, orderId)) return { processed: true };
      this.logger.warn('No matching order found for webhook', { orderId, event, paymentId: payment.id });
      return { processed: false, message: 'No matching order found' };
    }

    // Any failure below is thrown: Razorpay redelivers until it gets a 200, and
    // every step is safe to repeat.
    const problem = captured
      ? await this.applyCapturedPayment(competition, registration, payment, orderId)
      : await this.competitionRepository.markPaymentFailed(competition._id, registration.team);

    const { recordedBy } = ofOrder(registration);
    await recordPayment(this.transactionRepository, {
      source: 'coach',
      type: problem ? 'other' : 'team_submission',
      competition: competition._id,
      team: registration.team,
      coach: registration.coach,
      ...(recordedBy && { recordedBy }),
      amount: Number(payment.amount) / 100, // Razorpay reports paise; we store rupees
      paymentStatus: captured ? 'completed' : 'failed',
      description: problem
        ? `Needs review: money received but not used for the entry — ${problem}`
        : `Razorpay ${event} reconciled from webhook`,
      metadata: {
        razorpay_event: event,
        razorpay_order_id: orderId,
        razorpay_payment_id: payment.id,
        reconciledAt: new Date(),
        ...(problem && { needsReview: true }),
      },
    });

    this.logger[problem ? 'error' : 'info']('Razorpay webhook reconciled', {
      event,
      orderId,
      paymentId: payment.id,
      competitionId: String(competition._id),
      problem: problem || null,
    });
    return { processed: true };
  }

  /**
   * Money for a team order no entry holds any more: the coach withdrew while
   * paying, and the saved orders went with the entry. The notes we wrote on the
   * order still say whose it was, so it is recorded for an admin to refund.
   *
   * @returns {Promise<boolean>} false when the order is not for a team at a meet here
   */
  async recordUnmatchedPayment(payment, orderId) {
    const { competitionId, coachId, teamId, recordedBy } = (await fetchOrder(this.config, orderId))?.notes || {};
    if (![competitionId, coachId, teamId].every((id) => id && mongoose.isValidObjectId(id))) return false;
    if (!await this.competitionRepository.findById(competitionId, { select: '_id' })) return false;

    await recordPayment(this.transactionRepository, {
      source: 'coach',
      type: 'other',
      competition: competitionId,
      team: teamId,
      coach: coachId,
      ...(recordedBy && { recordedBy }),
      amount: Number(payment.amount) / 100,
      paymentStatus: 'completed',
      description: 'Needs review: money received but the team is no longer entered',
      metadata: {
        razorpay_event: 'payment.captured',
        razorpay_order_id: orderId,
        razorpay_payment_id: payment.id,
        reconciledAt: new Date(),
        needsReview: true,
      },
    });
    this.logger.error('Razorpay payment needs review: the team is no longer entered', { orderId, paymentId: payment.id, competitionId });
    return true;
  }

  /**
   * Submit the team this payment is for, as the coach's browser would have.
   *
   * @returns {Promise<string|undefined>} why the money could not be used for the
   *   entry (a second payment, or an amount the squad does not owe), so it is
   *   recorded for an admin to refund or fix; undefined when all is well
   */
  async applyCapturedPayment(competition, registration, payment, orderId) {
    // Already applied. Checked by payment, not by `isSubmitted`: a redelivery
    // must not submit again a team the Super Admin has since reopened.
    if (registration.paymentId === payment.id) return undefined;
    const recorded = await this.transactionRepository?.findOne(
      { 'metadata.razorpay_payment_id': payment.id, paymentStatus: 'completed' },
      { select: '_id' }
    );
    if (recorded) return undefined;

    if (registration.isSubmitted) return 'the team was already submitted';
    try {
      await completeTeamEntry(
        { competitionRepository: this.competitionRepository, logger: this.logger },
        { competition, registration, payment, orderId }
      );
      return undefined;
    } catch (error) {
      if (error instanceof ValidationError) return error.message;
      throw error;
    }
  }
}

module.exports = PaymentService;
