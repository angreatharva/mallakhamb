/**
 * The 24 h sent counter and the "daily limit reached" flag (plan Part B and
 * §5.5): a Gmail 429 holds every later send until the limit lifts, without
 * calling Gmail again, and the Help Desk banner reads the state.
 */
const EmailService = require('../../../../src/services/email/email.service');
const { isQuotaRefusal, QUOTA_ERROR_CODE } = EmailService;

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

function serviceWith(send) {
  const config = {
    get: (key) => ({
      'email.provider': 'nodemailer',
      'email.nodemailer': { host: 'smtp.example.com', port: 587, secure: false, user: 'u', password: 'p' },
    }[key]),
  };
  const service = new EmailService(config, logger);
  service.provider = { sendEmail: jest.fn(send) };
  service.sleep = () => Promise.resolve();
  return service;
}

const MAIL = { to: 'a@example.com', subject: 's', text: 't', html: '<p>t</p>' };

describe('EmailService daily limit', () => {
  it('counts accepted emails in a rolling 24 hours', async () => {
    const service = serviceWith(async () => ({ success: true, messageId: 'm1' }));
    await service.sendEmail(MAIL);
    await service.sendEmail(MAIL);
    service.sentAt.unshift(Date.now() - 25 * 3600e3);
    expect(service.getQuotaStatus()).toMatchObject({ sentLast24h: 2, dailyLimit: 500, exhausted: false, quotaExhaustedUntil: null });
  });

  it('a 429 sets the flag, is not retried, and holds later sends without calling the provider', async () => {
    const service = serviceWith(async () => { throw Object.assign(new Error('Gmail API send failed: 429 Too many'), { status: 429 }); });
    await expect(service.sendEmail(MAIL)).rejects.toMatchObject({ code: QUOTA_ERROR_CODE });
    expect(service.provider.sendEmail).toHaveBeenCalledTimes(1);
    await expect(service.sendEmail(MAIL)).rejects.toMatchObject({ code: QUOTA_ERROR_CODE });
    expect(service.provider.sendEmail).toHaveBeenCalledTimes(1);
    const status = service.getQuotaStatus();
    expect(status.exhausted).toBe(true);
    expect(Date.parse(status.quotaExhaustedUntil)).toBeGreaterThan(Date.now() + 23.9 * 3600e3);
  });

  it('uses the time in "Retry after …" when Gmail gives one, and lifts the flag after it', async () => {
    const at = new Date(Date.now() + 2 * 3600e3).toISOString();
    const service = serviceWith(async () => { throw Object.assign(new Error(`429 User-rate limit exceeded.  Retry after ${at}`), { status: 429 }); });
    await expect(service.sendEmail(MAIL)).rejects.toMatchObject({ code: QUOTA_ERROR_CODE });
    expect(service.getQuotaStatus().quotaExhaustedUntil).toBe(at);
    expect(service.getQuotaStatus(Date.parse(at) + 1).exhausted).toBe(false);
  });

  it('a plain failure is retried and is not a quota refusal', async () => {
    const service = serviceWith(async () => { throw Object.assign(new Error('500 backend'), { status: 500 }); });
    await expect(service.sendEmail(MAIL)).rejects.toThrow('500 backend');
    expect(service.provider.sendEmail).toHaveBeenCalledTimes(3);
    expect(service.getQuotaStatus().exhausted).toBe(false);
  });

  it('recognises the refusals Gmail uses for sending limits', () => {
    expect(isQuotaRefusal({ status: 429 })).toBe(true);
    expect(isQuotaRefusal({ status: 403, message: 'Daily Limit Exceeded' })).toBe(true);
    expect(isQuotaRefusal({ status: 403, message: 'Insufficient Permission' })).toBe(false);
    expect(isQuotaRefusal({ status: 401 })).toBe(false);
  });
});
