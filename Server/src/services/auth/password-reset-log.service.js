/**
 * The reset-request log behind the Password Help Desk
 * (docs/participation-certificates-plan.md, Part B).
 *
 * OTPService writes here every time it issues a code; the Help Desk reads it.
 * Every method is best-effort: a reset must never fail because this log could
 * not be written, so errors are logged and swallowed.
 *
 * The readable copy of a code is encrypted (data-encryption.util) and lives
 * only while the code can still be used. It is wiped when the code is used,
 * replaced by a newer one, burnt by wrong guesses, cancelled, or expires.
 *
 * Off when PASSWORD_HELPDESK_ENABLED=false: nothing is written, so no readable
 * copy of any code exists anywhere.
 *
 * @module services/auth/password-reset-log.service
 */

const PasswordResetRequest = require('../../models/PasswordResetRequest');
const { encrypt, decrypt } = require('../../utils/security/data-encryption.util');

const OPEN = { closedAt: null };

class PasswordResetLog {
  /**
   * @param {{ config: Object, logger: Object }} deps
   */
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
    this.model = PasswordResetRequest;
  }

  enabled() {
    return this.config?.get?.('features.passwordHelpdesk') !== false;
  }

  /**
   * Record a new code. Earlier open codes of the same kind for the account are
   * closed as superseded: the account only ever holds the newest one.
   *
   * @param {Object} p
   * @param {'password_reset'|'email_change'} p.kind
   * @param {string} p.accountType
   * @param {Object} p.account  the account document (or {_id, ...})
   * @param {string|null} p.code  plain code; null when none was made (no_email)
   * @param {Date} p.expiresAt
   * @param {string} [p.sentTo]
   * @param {string} [p.delivery]
   * @param {'self'|'helpdesk'} [p.source]
   * @param {{id: string, name?: string}} [p.issuedBy]
   * @param {boolean} [p.supersede=true] - false when no code was made, so the
   *   account's current code (and its row) stays valid
   * @returns {Promise<string|null>} the row id
   */
  async open({ kind, accountType, account, code, expiresAt, sentTo = null, delivery = 'pending', source = 'self', issuedBy = null, supersede = true }) {
    if (!this.enabled() || !account?._id) return null;
    try {
      const row = await this.model.create({
        kind,
        accountType,
        account: account._id,
        accountRole: accountType === 'admin' ? (account.role || 'admin') : null,
        name: nameOf(account),
        login: loginOf(account, accountType),
        sentTo: sentTo || account.email || null,
        expiresAt,
        codeEncrypted: code ? encrypt(String(code), this.config) : null,
        delivery,
        source,
        issuedBy: issuedBy?.id || null,
        revealedBy: issuedBy?.id ? [{ admin: issuedBy.id, name: issuedBy.name || null, at: new Date() }] : [],
      });
      // After the create, not before: of two codes issued at once, the newer
      // row survives.
      if (supersede) await this.close({ kind, accountType, accountId: account._id, except: row._id }, 'superseded');
      return String(row._id);
    } catch (error) {
      this.logger?.error?.('Reset request could not be logged', { kind, accountType, error: error.message });
      return null;
    }
  }

  /** Record how the email attempt ended. */
  async setDelivery(id, delivery) {
    if (!id) return;
    try {
      await this.model.updateOne({ _id: id }, { $set: { delivery } });
    } catch (error) {
      this.logger?.error?.('Reset request delivery could not be saved', { id, error: error.message });
    }
  }

  /**
   * Close the account's open codes of one kind and wipe their readable copy.
   * @param {{kind: string, accountType: string, accountId: *, except?: *}} who
   * @param {'used'|'expired'|'superseded'|'too_many_guesses'|'cancelled'} reason
   */
  async close({ kind, accountType, accountId, except = null }, reason) {
    if (!accountId) return;
    try {
      const now = new Date();
      await this.model.updateMany(
        { kind, accountType, account: accountId, ...OPEN, ...(except ? { _id: { $ne: except } } : {}) },
        {
          $set: { closedAt: now, closedReason: reason, codeEncrypted: null, ...(reason === 'used' ? { usedAt: now } : {}) },
        }
      );
    } catch (error) {
      this.logger?.error?.('Reset request could not be closed', { kind, accountType, error: error.message });
    }
  }

  /** Wipe the readable copy of every code past its expiry. */
  async sweepExpired(now = new Date()) {
    try {
      await this.model.updateMany(
        { expiresAt: { $lte: now }, ...OPEN },
        { $set: { closedAt: now, closedReason: 'expired', codeEncrypted: null } }
      );
    } catch (error) {
      this.logger?.error?.('Expired reset codes could not be swept', { error: error.message });
    }
  }

  /** The plain code of an open, unexpired row, or null. */
  readCode(row, now = new Date()) {
    if (!row || row.closedAt || !row.codeEncrypted) return null;
    if (new Date(row.expiresAt) <= now) return null;
    return decrypt(row.codeEncrypted, this.config);
  }
}

function nameOf(doc) {
  return doc?.name || [doc?.firstName, doc?.lastName].filter(Boolean).join(' ') || doc?.username || 'Account';
}

function loginOf(doc, type) {
  if (type === 'player') return doc?.loginId || doc?.email || null;
  return doc?.email || doc?.username || null;
}

module.exports = PasswordResetLog;
module.exports.nameOf = nameOf;
module.exports.loginOf = loginOf;
