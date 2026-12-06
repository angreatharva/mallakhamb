/**
 * Entries + lots downloads (owner, 2026-12-06): who counts as paid, the
 * meet's own age-group columns, and lots sorted by lot with only Team Lot | Team.
 */
const { buildEntryRows, buildLotRows, lotCategories, paidPlayers } = require('../../src/services/export/entries-lots-export.service');

const p = (id, gender, ageGroup) => ({ player: id, gender, ageGroup });
const coach = { firstName: 'Rajesh', lastName: 'Amrale', phone: '9800000001' };

const meet = (registeredTeams, extra = {}) => ({
  name: 'Navodit', competitionTypes: ['competition_1'],
  customAgeGroups: [{ key: 'CustomAbove16', label: 'Above 16', minAge: 16, maxAge: null }],
  ageGroups: [
    { gender: 'Male', ageGroup: 'Under14' }, { gender: 'Male', ageGroup: 'Under12' }, { gender: 'Male', ageGroup: 'CustomAbove16' },
    { gender: 'Female', ageGroup: 'Under14' },
  ],
  registeredTeams,
  ...extra,
});

describe('who counts as paid', () => {
  test('a submitted team counts its whole squad', () => {
    expect(paidPlayers({ isSubmitted: true, players: [p('a', 'Male', 'Under14'), p('b', 'Male', 'Under12')] })).toHaveLength(2);
  });
  test('a reopened team counts only the stamped players; an unstamped old one its squad', () => {
    const players = [p('a', 'Male', 'Under14'), p('b', 'Male', 'Under12')];
    expect(paidPlayers({ isSubmitted: false, paymentStatus: 'completed', players, paidEntries: [{ player: 'a', amount: 300 }] }).map((x) => x.player)).toEqual(['a']);
    expect(paidPlayers({ isSubmitted: false, paymentStatus: 'completed', players, paidEntries: [] })).toHaveLength(2);
  });
});

describe('the Entries sheet', () => {
  const sheet = buildEntryRows(meet([
    { team: { name: 'SGAM-B' }, coach, isSubmitted: true, paymentAmount: 600, paymentVerifiedAt: new Date('2026-11-18T10:00:00Z'),
      players: [p('a', 'Male', 'Under14'), p('b', 'Male', 'CustomAbove16'), p('c', 'Female', 'Under14')] },
    { team: { name: 'SGAM-A' }, coach, isSubmitted: false, paymentStatus: 'completed',
      players: [p('d', 'Male', 'Under12'), p('e', 'Male', 'Under12')], paidEntries: [{ player: 'd', amount: 300 }] },
    { team: { name: 'Unpaid Club' }, coach, isSubmitted: false, paymentStatus: 'pending', players: [p('f', 'Male', 'Under12')] },
  ]));

  test('columns are the meet\'s groups in age order, custom ones by name, per gender', () => {
    expect(sheet.header).toEqual(['#', 'Team', 'Coach', 'Coach phone',
      'Boys Under 12', 'Boys Under 14', 'Boys Above 16', 'Boys total',
      'Girls Under 14', 'Girls total', 'Total players', 'Amount paid (₹)', 'Paid on']);
  });

  test('one row per paid team, by name, counting paid players only', () => {
    expect(sheet.rows).toEqual([
      [1, 'SGAM-A', 'Rajesh Amrale', '9800000001', 1, 0, 0, 1, 0, 0, 1, 300, ''],
      [2, 'SGAM-B', 'Rajesh Amrale', '9800000001', 0, 1, 1, 2, 1, 1, 3, 600, '18-11-2026'],
    ]);
    expect(sheet.totals).toEqual(['', 'TOTAL', '', '', 1, 1, 1, 3, 1, 1, 4, 900, '']);
  });

  test('a player in a group the meet no longer lists still gets a column', () => {
    const s = buildEntryRows(meet([{ team: { name: 'X' }, coach, isSubmitted: true, players: [p('a', 'Female', 'Under16')] }]));
    expect(s.header).toContain('Girls Under 16');
  });
});

describe('the lots files', () => {
  test('Competition I: Team Lot | Team, lot ascending, undrawn teams last by name', () => {
    const out = buildLotRows({ playerWise: false, teams: [
      { name: 'Zeta', lotNo: null }, { name: 'B', lotNo: 3 }, { name: 'A', lotNo: 1 }, { name: 'Alpha', lotNo: null }, { name: 'C', lotNo: 2 },
    ] });
    expect(out.header).toEqual(['Team Lot', 'Team']);
    expect(out.rows).toEqual([[1, 'A'], [2, 'C'], [3, 'B'], ['', 'Alpha'], ['', 'Zeta']]);
    expect(out.drawn).toBe(true);
  });

  test('a final is athlete-wise: each finalist\'s lot with their team', () => {
    const out = buildLotRows({ playerWise: true, athletes: [{ lotNo: 2, team: { name: 'SGAM-A' } }, { lotNo: 1, team: { name: 'SGAM-B' } }] });
    expect(out.header).toEqual(['Lot', 'Team']);
    expect(out.rows).toEqual([[1, 'SGAM-B'], [2, 'SGAM-A']]);
  });

  test('nothing drawn is reported as such', () => {
    expect(buildLotRows({ playerWise: false, teams: [{ name: 'A', lotNo: null }] }).drawn).toBe(false);
  });

  test('one file per type / gender / group; All ages only for Competition II', () => {
    const cats = lotCategories(meet([], { competitionTypes: ['competition_1', 'competition_2'] }));
    const names = cats.map((c) => `${c.folder}/${c.file}`);
    expect(names).toEqual([
      'Competition I/Boys - Under 12.xlsx', 'Competition I/Boys - Under 14.xlsx', 'Competition I/Boys - Above 16.xlsx',
      'Competition I/Girls - Under 14.xlsx',
      'Competition II/Boys - All ages.xlsx', 'Competition II/Girls - All ages.xlsx',
    ]);
  });
});
