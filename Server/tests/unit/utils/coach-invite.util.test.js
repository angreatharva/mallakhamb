const { isInviteOnly, coachMayEnter } = require('../../../src/utils/competition/coach-invite.util');

describe('invite-only meets (user rule 2026-12-14)', () => {
  it('State, National and International are invite-only; the rest are open', () => {
    expect(['state', 'national', 'international'].map((level) => isInviteOnly({ level }))).toEqual([true, true, true]);
    expect(['district', 'zonal', 'university', 'dso'].map((level) => isInviteOnly({ level }))).toEqual([false, false, false, false]);
  });

  it('lets any coach into an open meet', () => {
    expect(coachMayEnter({ level: 'district' }, 'c1')).toBe(true);
  });

  it('lets only invited or already-entered coaches into an invite-only meet', () => {
    const meet = { level: 'state', invitedCoaches: ['c1'], registeredTeams: [{ coach: { _id: 'c2' } }] };
    expect(coachMayEnter(meet, 'c1')).toBe(true);
    expect(coachMayEnter(meet, 'c2')).toBe(true);
    expect(coachMayEnter(meet, 'c3')).toBe(false);
    expect(coachMayEnter({ level: 'national' }, 'c1')).toBe(false);
  });
});
