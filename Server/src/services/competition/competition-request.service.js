/**
 * Competition requests: an organiser asks to run their meet here, the Super
 * Admin approves (which creates the competition) or rejects.
 * Plan: docs/competition-requests-plan.md.
 *
 * @module services/competition/competition-request.service
 */

const crypto = require('crypto');
const Competition = require('../../models/Competition');
const CompetitionRequest = require('../../models/CompetitionRequest');
const { APPARATUS } = require('../../config/cop-rules');
const { ValidationError, ConflictError, NotFoundError } = require('../../errors');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING_PER_EMAIL = 3;
/** Past this many requests in 24 h the owners are no longer mailed: the Gmail limit is shared with password resets. */
const MAX_ALERTED_PER_DAY = 20;

/** The only competition fields a visitor may set; everything else sent is dropped. */
const COMPETITION_FIELDS = [
  'name', 'level', 'place', 'startDate', 'endDate', 'registrationOpenDate', 'feeDueDate', 'playerFee', 'lateFee',
  'apparatusFees', 'maxTeamSize', 'competitionTypes', 'apparatusByGender', 'ageGroups', 'customAgeGroups', 'description',
];

/** One line of typed text. Newlines go too: names end up in an email subject. */
function text(value, label, { min = 1, max }) {
  const clean = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (clean.length < min) throw new ValidationError(min > 1 && clean ? `${label} is too short` : `${label} is required`);
  if (clean.length > max) throw new ValidationError(`${label} must be at most ${max} characters`);
  return clean;
}

function longText(value, label, max) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (clean.length > max) throw new ValidationError(`${label} must be at most ${max} characters`);
  return clean;
}

function readRequester(raw = {}) {
  const requester = {
    name: text(raw?.name, 'Your name', { max: 100 }),
    organisation: text(raw?.organisation, 'Organisation', { max: 150 }),
    email: text(raw?.email, 'Email', { max: 254 }).toLowerCase(),
    phone: text(raw?.phone, 'Phone number', { max: 30 }).replace(/[^\d+\-() ]/g, ''),
    message: longText(raw?.message, 'Message', 1000),
  };
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(requester.email)) throw new ValidationError('Enter a valid email address');
  const digits = requester.phone.replace(/\D/g, '').length;
  if (digits < 10 || digits > 15) throw new ValidationError('Phone number must contain between 10 and 15 digits');
  return requester;
}

function readApparatusFees(raw) {
  const fees = {};
  for (const name of APPARATUS) {
    const value = raw?.[name];
    if (value === undefined || value === null || value === '') continue;
    const fee = Number(value);
    if (!Number.isFinite(fee) || fee < 0) throw new ValidationError(`${name} fee must be zero or more`);
    fees[name] = fee;
  }
  return fees;
}

const dateWords = (value) => new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

class CompetitionRequestService {
  constructor({ superAdminService, authenticationService, adminRepository, emailService, config, logger }) {
    this.superAdmin = superAdminService;
    this.authentication = authenticationService;
    this.admins = adminRepository;
    this.email = emailService;
    this.config = config;
    this.logger = logger;
  }

  // ─── The organiser ──────────────────────────────────────────────────────

  /** Check the visitor's details exactly as creating the meet would. */
  readCompetition(raw = {}) {
    const picked = Object.fromEntries(COMPETITION_FIELDS.filter((key) => raw?.[key] !== undefined).map((key) => [key, raw[key]]));
    const start = new Date(typeof picked.startDate === 'string' ? picked.startDate : NaN);
    const end = new Date(typeof picked.endDate === 'string' ? picked.endDate : NaN);
    if (Number.isNaN(start.getTime())) throw new ValidationError('Start date is required');
    if (Number.isNaN(end.getTime())) throw new ValidationError('End date is required');
    if (start.getTime() <= Date.now()) throw new ValidationError('The start date must be in the future');
    if (!Array.isArray(picked.competitionTypes) || !picked.competitionTypes.length) throw new ValidationError('Select at least one competition type');
    if (!Array.isArray(picked.ageGroups) || !picked.ageGroups.length) throw new ValidationError('Select at least one age group');
    if (picked.playerFee === undefined || picked.playerFee === null || picked.playerFee === '') throw new ValidationError('Enter a per-player fee');

    const body = this.superAdmin.buildCompetitionBody({
      ...picked,
      name: text(picked.name, 'Competition name', { min: 3, max: 200 }),
      place: text(picked.place, 'Place', { min: 2, max: 100 }),
      description: longText(picked.description, 'Description', 1000),
      competitionTypes: [...new Set(picked.competitionTypes)],
      apparatusByGender: picked.apparatusByGender ?? {},
      apparatusFees: readApparatusFees(picked.apparatusFees),
      year: start.getUTCFullYear(),
      startDate: start,
      endDate: end,
    });
    const invalid = new Competition(body).validateSync();
    if (invalid) throw new ValidationError(Object.values(invalid.errors)[0].message);
    return body;
  }

  async submit(raw = {}) {
    const requester = readRequester(raw.requester);
    const competition = this.readCompetition(raw.competition);
    await this._assertFree(competition);
    if (await CompetitionRequest.countDocuments({ status: 'pending', 'requester.email': requester.email }) >= MAX_PENDING_PER_EMAIL) {
      throw new ConflictError('You already have requests waiting for a decision. We will reply to those first.');
    }
    const request = await CompetitionRequest.create({ requester, competition });
    this.logger.info('Competition requested', { requestId: String(request._id) });
    this._alertOwners(request).catch((error) => this.logger.error('Competition request alert failed', { error: error.message }));
    return request;
  }

  /** The database refuses a second meet with this name, place and year, deleted ones included. */
  async _assertFree({ name, place, year }, exceptId = null) {
    if (await Competition.exists({ name, place, year, _id: { $ne: exceptId } })) {
      throw new ConflictError(`A competition called "${name}" in ${place} already exists for ${year}. Use a different name.`);
    }
  }

  // ─── The Super Admin ────────────────────────────────────────────────────

  /** Everything waiting, then the latest decisions. */
  async list() {
    const [pending, decided] = await Promise.all([
      CompetitionRequest.find({ status: 'pending' }).sort({ createdAt: 1 }).limit(200).lean(),
      CompetitionRequest.find({ status: { $ne: 'pending' } }).sort({ decidedAt: -1 }).limit(100).lean(),
    ]);
    return [...pending, ...decided];
  }

  async _pending(requestId) {
    const request = await CompetitionRequest.findById(requestId).lean();
    if (!request) throw new NotFoundError('Competition request');
    if (request.status !== 'pending') throw new ConflictError(`This request was already ${request.status}`);
    return request;
  }

  /** Move out of `pending` once; null when somebody else just did. */
  _decide(requestId, actorId, change) {
    return CompetitionRequest.findOneAndUpdate(
      { _id: requestId, status: 'pending' },
      { $set: { ...change, decidedBy: actorId, decidedAt: new Date() } },
      { returnDocument: 'after' }
    ).lean();
  }

  /**
   * Create the competition. Every step can be repeated, and the request stays
   * pending until the last one, so a failure part-way is fixed by approving again.
   */
  async approve(requestId, { giveRequesterAccess = true, adminIds = [] }, actorId) {
    const request = await this._pending(requestId);
    const { competition: details, requester } = request;
    let created = await Competition.exists({ _id: request._id });
    if (!created) {
      if (new Date(details.startDate).getTime() <= Date.now()) {
        throw new ValidationError('The start date has passed. Reject this request and ask for new dates.');
      }
      await this._assertFree(details, request._id);
    }

    const admins = new Set();
    for (const id of adminIds) {
      if (!await this.admins.findById(id)) throw new NotFoundError('Admin');
      admins.add(String(id));
    }
    let newAccount = false;
    if (giveRequesterAccess) {
      const access = await this._requesterAdmin(requester);
      newAccount = access.created;
      admins.add(access.id);
    }

    if (!created) {
      try {
        await this.superAdmin.createCompetition({ ...details, _id: request._id, admins: [...admins] }, actorId);
      } catch (error) {
        // A second click got here first; the shared _id means there is still only one meet.
        created = error.code === 11000 && await Competition.exists({ _id: request._id });
        if (!created) throw error;
      }
    }
    if (created) {
      for (const id of admins) await this.superAdmin.assignAdminToCompetition(String(request._id), id);
    }

    const decided = await this._decide(request._id, actorId, { status: 'approved' });
    if (decided) this._tellApproved(decided, { giveRequesterAccess, newAccount });
    return decided || CompetitionRequest.findById(requestId).lean();
  }

  /** The organiser's Admin account: theirs if they have one, else a new one they set the password for. */
  async _requesterAdmin({ name, email }) {
    const existing = await this.admins.findByEmail(email);
    if (existing) {
      if (existing.isActive === false) throw new ConflictError(`The Admin account for ${email} is deactivated. Activate it, or pick another admin.`);
      return { id: String(existing._id), created: false };
    }
    const { user } = await this.authentication.register(
      { name, email, password: `${crypto.randomBytes(24).toString('base64url')}aA1!`, role: 'admin' }, 'admin'
    );
    return { id: String(user._id), created: true };
  }

  async reject(requestId, reason, actorId) {
    const why = longText(reason, 'Reason', 500);
    if (why.length < 3) throw new ValidationError('Give a reason. It is emailed to the organiser.');
    const request = await this._pending(requestId);
    if (await Competition.exists({ _id: request._id })) {
      throw new ConflictError('Approval already created this competition but did not finish. Approve it again, then delete the competition if it is not wanted.');
    }
    const decided = await this._decide(request._id, actorId, { status: 'rejected', rejectReason: why });
    if (!decided) throw new ConflictError('This request was just decided');
    this._mail(decided.requester.email, {
      userName: decided.requester.name,
      title: 'Your competition request was not approved',
      message: `We could not approve "${decided.competition.name}".\n\nReason: ${why}\n\nYou can change the details and send a new request.`,
      actionUrl: this._link('/host-competition'),
      actionText: 'Send a new request',
    });
    return decided;
  }

  // ─── Mail ───────────────────────────────────────────────────────────────

  _link(path) {
    return `${String(this.config.get('server.frontendUrl') || '').replace(/\/+$/, '')}${path}`;
  }

  /** In the background; a mail that fails never fails the request or the decision. */
  _mail(to, data) {
    return this.email.sendNotification(to, data)
      .catch((error) => this.logger.error('Competition request email failed', { title: data.title, error: error.message }));
  }

  async _alertOwners({ requester, competition }) {
    const today = await CompetitionRequest.countDocuments({ createdAt: { $gte: new Date(Date.now() - DAY_MS) } });
    if (today > MAX_ALERTED_PER_DAY) {
      this.logger.warn('Competition request saved without an email: too many today', { today });
      return;
    }
    await Promise.all(this.config.get('email.competitionRequestEmails').map((to) => this._mail(to, {
      userName: 'Super Admin',
      title: `New competition request: ${competition.name}`,
      message: [
        `Competition: ${competition.name}`,
        `Level: ${competition.level}`,
        `Place: ${competition.place}`,
        `Dates: ${dateWords(competition.startDate)} to ${dateWords(competition.endDate)}`,
        `Fee per player: ₹${competition.playerFee}`,
        '',
        `Organiser: ${requester.name}, ${requester.organisation}`,
        `Phone: ${requester.phone}`,
        `Email: ${requester.email} (not verified)`,
        ...(requester.message ? ['', `Message: ${requester.message}`] : []),
      ].join('\n'),
      actionUrl: this._link('/superadmin/dashboard/management?section=requests'),
      actionText: 'Review the request',
    })));
  }

  _tellApproved({ requester, competition }, { giveRequesterAccess, newAccount }) {
    const access = newAccount
      ? `You can manage it as an Admin. Set your password first: open the link below and enter ${requester.email}. Then sign in at ${this._link('/admin/login')}.`
      : `You can manage it with your Admin account: ${this._link('/admin/login')}.`;
    this._mail(requester.email, {
      userName: requester.name,
      title: 'Your competition is approved',
      message: [`"${competition.name}" is now on Mallakhamb Competition.`, ...(giveRequesterAccess ? ['', access] : [])].join('\n'),
      ...(newAccount
        ? { actionUrl: this._link('/forgot-password?role=admin'), actionText: 'Set your password' }
        : { actionUrl: this._link(giveRequesterAccess ? '/admin/login' : '/'), actionText: 'Open the website' }),
    });
  }
}

module.exports = CompetitionRequestService;
