/**
 * Invite-only meets (user rule 2026-12-14).
 *
 * State, National and International meets are entered by invitation: the
 * meet's Admin or the Super Admin lists the coaches on
 * `Competition.invitedCoaches`. A coach whose team is already entered stays
 * in, so turning a meet invite-only never locks out a squad that registered
 * before (no migration needed). The walk-in desk is exempt — an admin entering
 * a coach there is the invitation.
 *
 * @module utils/competition/coach-invite.util
 */

const { INVITE_ONLY_LEVELS } = require('../../config/competition-levels');

const sameId = (a, b) => a != null && b != null && String(a._id || a) === String(b._id || b);

/** Is this meet entered by invitation only? */
function isInviteOnly(competition) {
  return INVITE_ONLY_LEVELS.includes(competition?.level);
}

/**
 * May this coach see and enter the meet?
 *
 * @param {Object} competition - with `level`, `invitedCoaches`, `registeredTeams`
 * @param {*} coachId - the team's coach (teamCoachOf)
 * @returns {boolean}
 */
function coachMayEnter(competition, coachId) {
  if (!isInviteOnly(competition)) return true;
  return (competition.invitedCoaches || []).some((id) => sameId(id, coachId))
    || (competition.registeredTeams || []).some((rt) => sameId(rt.coach, coachId));
}

module.exports = { isInviteOnly, coachMayEnter };
