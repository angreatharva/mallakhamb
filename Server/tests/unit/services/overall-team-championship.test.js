/**
 * Overall Team Championship endpoint (user rule 2026-12-12): one gender, every
 * age group the meet runs, every apparatus that gender competes on.
 */
const PublicService = require('../../../src/services/public/public.service');

const POLE = 'Pole Mallakhamb';
const ROPE = 'Rope Mallakhamb';
const HANGING = 'Hanging Mallakhamb';
const noopLogger = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };

const competition = (entries) => ({
  _id: 'comp-1',
  maxTeamSize: 4,
  competitionTypes: ['competition_1'],
  apparatusByGender: { competition_1: { Male: [POLE, HANGING, ROPE], Female: [POLE, ROPE] } },
  ageGroups: [
    { gender: 'Female', ageGroup: 'Under14' },
    { gender: 'Female', ageGroup: 'Under12' },
    { gender: 'Male', ageGroup: 'Under10' },
  ],
  registeredTeams: [{ team: 't1', isSubmitted: true, players: entries }],
});

/** A published sheet: three athletes on each of the given apparatus. */
const sheet = (ageGroup, apparatus, ids) => ({
  teamId: { _id: 't1', name: 'Team One' },
  teamName: 'Team One',
  ageGroup,
  playerScores: apparatus.flatMap((app) => ids.map((id) => ({ playerId: id, playerName: id, apparatus: app, finalScore: 8 }))),
});

const build = (entries, docs) => {
  const service = new PublicService({
    competitionRepository: { findById: jest.fn(async () => competition(entries)) },
    scoreRepository: { find: jest.fn() },
    logger: noopLogger,
  });
  jest.spyOn(service, 'getPublicScores').mockResolvedValue(docs);
  return service;
};

const U12 = ['a1', 'a2', 'a3'];
const U14 = ['b1', 'b2', 'b3'];
const entry = (id, ageGroup) => ({ player: id, gender: 'Female', ageGroup, apparatus: { competition_1: [POLE, ROPE] } });
const allEntries = [...U12.map((id) => entry(id, 'Under12')), ...U14.map((id) => entry(id, 'Under14'))];

describe('getPublicOverallTeamChampionship', () => {
  it('uses the gender\'s own age groups (youngest first) and apparatus, never Hanging for girls', async () => {
    const service = build(allEntries, [
      sheet('Under12', [POLE, ROPE, HANGING], U12),
      sheet('Under14', [POLE, ROPE], U14),
    ]);
    const res = await service.getPublicOverallTeamChampionship('comp-1', { gender: 'Female' });
    expect(res.ageGroups).toEqual(['Under12', 'Under14']);
    expect(res.apparatus).toEqual([POLE, ROPE]);
    expect(res.teams[0]).toMatchObject({ teamName: 'Team One', complete: true, totalScore: 96, rank: 1 });
    expect(res.provisional).toBe(false);
    expect(service.getPublicScores).toHaveBeenCalledWith('comp-1', { gender: 'Female', competitionType: 'competition_1' });
  });

  it('is provisional while an entered athlete has no published score yet', async () => {
    const service = build([...allEntries, entry('late', 'Under14')], [
      sheet('Under12', [POLE, ROPE], U12),
      sheet('Under14', [POLE, ROPE], U14),
    ]);
    const res = await service.getPublicOverallTeamChampionship('comp-1', { gender: 'Female' });
    expect(res.provisional).toBe(true);
  });

  it('a missing age group leaves the team short', async () => {
    const service = build(allEntries, [sheet('Under12', [POLE, ROPE], U12)]);
    const res = await service.getPublicOverallTeamChampionship('comp-1', { gender: 'Female' });
    expect(res.teams[0].complete).toBe(false);
    expect(res.teams[0].gaps).toHaveLength(2);
    expect(res.provisional).toBe(true);
  });
});
