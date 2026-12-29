import { describe, expect, it } from 'vitest';
import { blankCompetitionForm, competitionFormError, competitionPayload, competitionToForm } from './competitionForm';

const filled = () => ({
  ...blankCompetitionForm(),
  name: 'Pune District Open', place: 'Pune', startDate: '2030-01-10', endDate: '2030-01-11',
  apparatusByGender: { competition_1: { Male: ['Pole Mallakhamb', 'Rope Mallakhamb'], Female: ['Rope Mallakhamb', 'Hanging Mallakhamb'] } },
  ageGroups: [{ ageGroup: 'Under14', gender: 'Male' }], playerFee: '250', maxTeamSize: 6,
});

describe('competitionForm', () => {
  it('sends numbers, clears empty dates and never sends Hanging for women', () => {
    const body = competitionPayload(filled());
    expect(body).toMatchObject({ level: 'district', playerFee: 250, lateFee: 0, registrationOpenDate: null, feeDueDate: null, maxTeamSize: 6 });
    expect(body.apparatusByGender.competition_1.Female).not.toContain('Hanging Mallakhamb');
    expect(body).not.toHaveProperty('year');
    expect(body).not.toHaveProperty('admins');
  });

  it('reads a stored meet back into the same body', () => {
    const body = competitionPayload(filled());
    const stored = { ...body, startDate: `${body.startDate}T00:00:00.000Z`, endDate: `${body.endDate}T00:00:00.000Z`, admins: [{ _id: 'a1' }], year: 2030 };
    expect(competitionPayload(competitionToForm(stored))).toEqual(body);
  });

  it.each([
    [{}, null],
    [{ ageGroups: [] }, /age group/],
    [{ apparatusByGender: {} }, /apparatus for Competition I/],
    [{ maxTeamSize: null }, /max team size/],
    [{ playerFee: '' }, /per-player fee/],
    [{ feeDueDate: '2030-01-10' }, /before the start date/],
    [{ lateFee: '50' }, /last date to pay/],
  ])('checks %j', (change, expected) => {
    const error = competitionFormError({ ...filled(), ...change });
    if (expected) expect(error).toMatch(expected); else expect(error).toBeNull();
  });
});
