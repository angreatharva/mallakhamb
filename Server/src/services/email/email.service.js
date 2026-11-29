/**
 * Email Service
 * 
 * Unified email service with multiple provider support, template rendering,
 * retry logic, queueing, and delivery tracking.
 * 
 * Requirements: 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7
 */

const NodemailerAdapter = require('./nodemailer.adapter');
const { noopMetrics } = require('../../infrastructure/prometheus/registry');
const ResendAdapter = require('./resend.adapter');
const GmailApiAdapter = require('./gmail-api.adapter');
const NoneAdapter = require('./none.adapter');
const { generateOTPEmail } = require('./templates/otp.template');
const { generatePasswordResetEmail } = require('./templates/password-reset.template');
const { generateNotificationEmail } = require('./templates/notification.template');
const EmailLedger = require('./email-ledger');

const DAY_MS = 24 * 60 * 60 * 1000;
const QUOTA_ERROR_CODE = 'EMAIL_QUOTA_EXHAUSTED';

/**
 * The error every send gets while the daily limit is reached. `code` is how
 * OTPService tells "held until the quota is back" from a real failure.
 * @param {Date} until
 * @returns {Error}
 */
function quotaError(until) {
  const error = new Error(`Daily email limit reached; sending resumes around ${until.toISOString()}`);
  error.code = QUOTA_ERROR_CODE;
  error.retryAt = until;
  return error;
}

/**
 * Did the provider refuse because the account's sending limit is used up?
 * Gmail answers 429 (and, for some limits, 403 "…Limit Exceeded").
 * @param {Error} error
 * @returns {boolean}
 */
function isQuotaRefusal(error) {
  if (!error) return false;
  if (error.code === QUOTA_ERROR_CODE) return true;
  const status = Number(error.status || error.statusCode || 0);
  if (status === 429) return true;
  return status === 403 && /limit exceeded|rate limit/i.test(String(error.message || ''));
}

/**
 * When the limit lifts: Gmail's message often says "Retry after <ISO time>";
 * otherwise a full 24 hours, which is what Google documents.
 * @param {Error} error
 * @param {number} now
 * @returns {Date}
 */
function retryTimeOf(error, now) {
  const match = /retry after\s+([0-9T:.\-]+Z)/i.exec(String(error?.message || ''));
  const at = match ? Date.parse(match[1]) : NaN;
  return new Date(Number.isFinite(at) && at > now ? at : now + DAY_MS);
}

class EmailService {
  /**
   * Create an email service
   * @param {ConfigManager} configManager - Configuration manager instance
   * @param {Logger} logger - Logger instance
   * @param {Object} [metrics] - Prometheus metrics (createMetrics); optional
   */
  constructor(configManager, logger, metrics = noopMetrics) {
    this.config = configManager;
    this.logger = logger;
    this.metrics = metrics || noopMetrics;
    this.provider = null;
    this.queue = [];
    this.deliveryLog = new Map();
    this.isProcessingQueue = false;
    this.maxRetries = 3;
    this.retryDelay = 1000; // 1 second initial delay
    // checkHealth() opens a real connection to the provider, and /api/health
    // is polled by monitoring — cache the answer instead of dialling out on
    // every poll.
    this.healthCacheMs = 5 * 60 * 1000;
    this.healthCache = null;
    /*
     * The rolling 24 h count, the "limit reached" flag and the limit itself
     * live in MongoDB (EmailLedger: EmailSendLog + EmailSettings, plan §5.5),
     * shared by every VM and surviving restarts. `localHeldUntil` is this
     * process's own copy of the flag, honoured even when the database is down.
     */
    this.ledger = new EmailLedger({ logger });
    this.localHeldUntil = null;
    this.initialize();
  }

  /**
   * Initialize email provider based on configuration
   */
  initialize() {
    try {
      const providerType = this.config.get('email.provider');

      if (providerType === 'resend') {
        this.provider = new ResendAdapter(
          this.config.get('email.resend'),
          this.logger
        );
      } else if (providerType === 'gmail-api') {
        this.provider = new GmailApiAdapter(
          this.config.get('email.gmailApi'),
          this.logger
        );
      } else if (providerType === 'none') {
        this.provider = new NoneAdapter({ capture: this.config.get('email.capture') === true }, this.logger);
      } else {
        // Default to nodemailer
        this.provider = new NodemailerAdapter(
          this.config.get('email.nodemailer'),
          this.logger
        );
      }

      this.logger.info('Email service initialized', { provider: providerType });
    } catch (error) {
      this.logger.error('Email service initialization failed', { error: error.message });
      throw error;
    }
  }

  /**
   * Validate email address format
   * @param {string} email - Email address to validate
   * @returns {boolean} True if email is valid
   */
  validateEmail(email) {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
  }

  /**
   * Send email with retry logic
   * @param {Object} options - Email options
   * @param {string} options.to - Recipient email address
   * @param {string} options.subject - Email subject
   * @param {string} options.text - Plain text content
   * @param {string} options.html - HTML content
   * @param {string} options.from - Sender email address (optional)
   * @param {boolean} options.queue - Queue email for async sending (default: false)
   * @param {string} [options.kind] - what it is, for the daily count's split:
   *   password_reset, password_changed, email_change, player_id, level_team,
   *   qualifiers, certificates, other (default)
   * @param {string} [options.reservationId] - a slot from ledger.reserve() this send uses
   * @param {string} [options.competition] - the meet it is about, if any
   * @returns {Promise<Object>} Send result
   */
  async sendEmail(options) {
    try {
      // Validate email address
      if (!this.validateEmail(options.to)) {
        throw new Error(`Invalid email address: ${options.to}`);
      }

      // If queueing is enabled, add to queue
      if (options.queue) {
        return this.queueEmail(options);
      }

      // Send immediately with retry logic
      return await this.sendWithRetry(options);
    } catch (error) {
      this.logger.error('Email send failed', {
        to: options.to,
        subject: options.subject,
        error: error.message
      });
      throw error;
    }
  }

  /**
   * Send email with exponential backoff retry
   * @param {Object} options - Email options
   * @param {number} attempt - Current attempt number
   * @returns {Promise<Object>} Send result
   */
  async sendWithRetry(options, attempt = 1) {
    // While the daily limit is reached every send would be refused anyway:
    // hold it without calling the provider (and without retries).
    const heldUntil = await this.quotaHeldUntil();
    if (heldUntil) {
      this.metrics.business.emailSent(this.config.get('email.provider'), 'failed');
      this._log(options, 'refused_quota');
      throw quotaError(heldUntil);
    }

    try {
      const result = await this.provider.sendEmail(options);

      // Track delivery
      this.trackDelivery(options.to, result);
      this.metrics.business.emailSent(this.config.get('email.provider'), 'sent');
      this._log(options, 'sent');

      return result;
    } catch (error) {
      if (isQuotaRefusal(error)) {
        const until = retryTimeOf(error, Date.now());
        this.localHeldUntil = until;
        // Shared: the other VM and Render stop sending too.
        this.ledger.markQuotaExhausted(until);
        this.logger.error('Email provider refused: daily sending limit reached', {
          to: options.to, until: until.toISOString(), error: error.message,
        });
        this.metrics.business.emailSent(this.config.get('email.provider'), 'failed');
        this._log(options, 'refused_quota');
        throw quotaError(until);
      }
      if (attempt < this.maxRetries) {
        const delay = this.retryDelay * Math.pow(2, attempt - 1); // Exponential backoff

        this.logger.warn('Email send failed, retrying', {
          to: options.to,
          attempt,
          nextRetryIn: delay,
          error: error.message
        });

        await this.sleep(delay);
        return this.sendWithRetry(options, attempt + 1);
      }

      // Max retries reached
      this.logger.error('Email send failed after max retries', {
        to: options.to,
        attempts: attempt,
        error: error.message
      });

      // Track failed delivery
      this.trackDelivery(options.to, {
        success: false,
        error: error.message,
        attempts: attempt
      });
      this.metrics.business.emailSent(this.config.get('email.provider'), 'failed');
      this._log(options, 'failed');

      throw error;
    }
  }

  /** Log the attempt in the shared count. Never awaited, never throws. */
  _log(options, outcome) {
    this.ledger.record({
      kind: options.kind || 'other', outcome, competition: options.competition || null,
      reservationId: options.reservationId || null,
    });
  }

  /**
   * When sending resumes, while the daily limit is reached: the later of this
   * process's own flag and the shared one (read through a ~30 s cache).
   * @returns {Promise<Date|null>}
   */
  async quotaHeldUntil(now = Date.now()) {
    let until = this.localHeldUntil && this.localHeldUntil.getTime() > now ? this.localHeldUntil : null;
    if (!until) this.localHeldUntil = null;
    try {
      const settings = await this.ledger.settings();
      const shared = settings.quotaExhaustedUntil ? new Date(settings.quotaExhaustedUntil) : null;
      if (shared && shared.getTime() > now && (!until || shared > until)) until = shared;
    } catch {
      // The ledger never throws; this is only belt and braces.
    }
    return until;
  }

  /**
   * For the Password Help Desk banner (and the certificates desk): the shared
   * rolling-24 h count from the database, the split by kind, when sends free
   * up, the limit, the reserve and the flag. `sentLast24h` is null (and
   * `degraded` true) when the database cannot answer.
   */
  async getQuotaStatus(now = new Date()) {
    const status = await this.ledger.status(now);
    const local = this.localHeldUntil && this.localHeldUntil > now ? this.localHeldUntil : null;
    if (local && (!status.quotaExhaustedUntil || local > new Date(status.quotaExhaustedUntil))) {
      status.exhausted = true;
      status.quotaExhaustedUntil = local.toISOString();
    }
    return { provider: this.config.get('email.provider'), ...status };
  }

  /**
   * Queue email for asynchronous sending
   * @param {Object} options - Email options
   * @returns {Object} Queue result
   */
  queueEmail(options) {
    const queueId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    this.queue.push({
      id: queueId,
      options,
      addedAt: new Date()
    });

    this.logger.info('Email queued', {
      queueId,
      to: options.to,
      queueSize: this.queue.length
    });

    // Start processing queue if not already processing
    if (!this.isProcessingQueue) {
      this.processQueue();
    }

    return {
      success: true,
      queued: true,
      queueId,
      queueSize: this.queue.length
    };
  }

  /**
   * Process email queue
   */
  async processQueue() {
    if (this.isProcessingQueue || this.queue.length === 0) {
      return;
    }

    this.isProcessingQueue = true;
    this.logger.info('Processing email queue', { queueSize: this.queue.length });

    while (this.queue.length > 0) {
      const item = this.queue.shift();

      try {
        await this.sendWithRetry(item.options);
        this.logger.info('Queued email sent', { queueId: item.id, to: item.options.to });
      } catch (error) {
        this.logger.error('Queued email failed', {
          queueId: item.id,
          to: item.options.to,
          error: error.message
        });
      }

      // Small delay between emails to avoid rate limiting
      await this.sleep(100);
    }

    this.isProcessingQueue = false;
    this.logger.info('Email queue processing completed');
  }

  /**
   * Track email delivery
   * @param {string} to - Recipient email
   * @param {Object} result - Send result
   */
  trackDelivery(to, result) {
    const deliveryRecord = {
      to,
      timestamp: new Date(),
      success: result.success,
      messageId: result.messageId,
      provider: result.provider,
      error: result.error,
      attempts: result.attempts
    };

    this.deliveryLog.set(result.messageId || `failed-${Date.now()}`, deliveryRecord);

    // Limit delivery log size (keep last 1000 records)
    if (this.deliveryLog.size > 1000) {
      const firstKey = this.deliveryLog.keys().next().value;
      this.deliveryLog.delete(firstKey);
    }

    this.logger.debug('Email delivery tracked', deliveryRecord);
  }

  /**
   * Get delivery status for a message
   * @param {string} messageId - Message ID
   * @returns {Object|null} Delivery record or null
   */
  getDeliveryStatus(messageId) {
    return this.deliveryLog.get(messageId) || null;
  }

  /**
   * Get delivery statistics
   * @returns {Object} Delivery statistics
   */
  getDeliveryStats() {
    const records = Array.from(this.deliveryLog.values());
    const total = records.length;
    const successful = records.filter(r => r.success).length;
    const failed = total - successful;

    return {
      total,
      successful,
      failed,
      successRate: total > 0 ? ((successful / total) * 100).toFixed(2) : 0,
      queueSize: this.queue.length
    };
  }

  /**
   * Send OTP email
   * @param {string} to - Recipient email
   * @param {Object} data - OTP data
   * @param {string} data.otp - OTP code
   * @param {string} data.userName - User name
   * @param {number} data.expiryMinutes - OTP expiry time
   * @returns {Promise<Object>} Send result
   */
  async sendOTP(to, data) {
    const { subject, text, html } = generateOTPEmail(data);

    return this.sendEmail({
      kind: 'password_reset',
      to,
      subject,
      text,
      html
    });
  }

  /**
   * Send password reset confirmation email
   * @param {string} to - Recipient email
   * @param {Object} data - Password reset data
   * @param {string} data.userName - User name
   * @param {string} data.resetLink - Reset link (optional)
   * @returns {Promise<Object>} Send result
   */
  async sendPasswordReset(to, data) {
    const { subject, text, html } = generatePasswordResetEmail(data);

    return this.sendEmail({
      kind: 'password_changed',
      to,
      subject,
      text,
      html
    });
  }

  /**
   * Send notification email
   * @param {string} to - Recipient email
   * @param {Object} data - Notification data
   * @param {string} data.userName - User name
   * @param {string} data.title - Notification title
   * @param {string} data.message - Notification message
   * @param {string} data.actionUrl - Action URL (optional)
   * @param {string} data.actionText - Action button text (optional)
   * @returns {Promise<Object>} Send result
   */
  async sendNotification(to, data, { kind = 'other', competition = null } = {}) {
    const { subject, text, html } = generateNotificationEmail(data);

    return this.sendEmail({
      kind,
      competition,
      to,
      subject,
      text,
      html
    });
  }

  /**
   * Preview email (for development)
   * @param {string} template - Template name (otp, password-reset, notification)
   * @param {Object} data - Template data
   * @returns {Object} Email content
   */
  previewEmail(template, data) {
    switch (template) {
      case 'otp':
        return generateOTPEmail(data);
      case 'password-reset':
        return generatePasswordResetEmail(data);
      case 'notification':
        return generateNotificationEmail(data);
      default:
        throw new Error(`Unknown template: ${template}`);
    }
  }

  /**
   * Verify provider configuration
   * @returns {Promise<boolean>} True if configuration is valid
   */
  async verifyConfiguration() {
    try {
      return await this.provider.verifyConfiguration();
    } catch (error) {
      this.logger.error('Email configuration verification failed', { error: error.message });
      return false;
    }
  }

  /**
   * Health probe used by HealthMonitor. Unlike "a provider is configured", this
   * asks the provider to actually connect/authenticate, so a host that blocks
   * the provider (Render free blocking SMTP) shows up as unhealthy instead of
   * passing silently. Cached for `healthCacheMs`.
   * @returns {Promise<{healthy: boolean, provider: string, checkedAt: string}>}
   */
  async checkHealth() {
    const now = Date.now();
    if (this.healthCache && now - this.healthCache.at < this.healthCacheMs) {
      return this.healthCache.result;
    }

    const healthy = await this.verifyConfiguration();
    const result = {
      healthy,
      provider: this.config.get('email.provider'),
      checkedAt: new Date(now).toISOString(),
      ...(healthy ? {} : { message: 'Email provider unreachable or credentials rejected' }),
    };
    this.healthCache = { at: now, result };
    return result;
  }

  /**
   * Sleep utility for delays
   * @param {number} ms - Milliseconds to sleep
   * @returns {Promise<void>}
   */
  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

module.exports = EmailService;
module.exports.QUOTA_ERROR_CODE = QUOTA_ERROR_CODE;
module.exports.isQuotaRefusal = isQuotaRefusal;
