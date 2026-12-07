const { ageGenderBreakdown } = require('../../src/config/payment.config');

describe('ageGenderBreakdown', () => {
  it('counts entries per age group + gender and which are paid', () => {
    const rows = ageGenderBreakdown([
      { // paid via paidEntries: only p1
        paymentStatus: 'completed',
        paidEntries: [{ player: 'p1' }],
        players: [
          { player: 'p1', ageGroup: 'Under10', gender: 'Female' },
          { player: 'p2', ageGroup: 'Under10', gender: 'Female' },
        ],
      },
      { // paid before paidEntries existed: everyone paid
        paymentStatus: 'completed',
        players: [{ player: { _id: 'p3' }, ageGroup: 'Under10', gender: 'Male' }],
      },
      { // not paid
        paymentStatus: 'pending',
        players: [{ player: 'p4', ageGroup: 'Under10', gender: 'Female' }],
      },
    ]);
    expect(rows).toEqual([
      { ageGroup: 'Under10', gender: 'Female', total: 3, paid: 1 },
      { ageGroup: 'Under10', gender: 'Male', total: 1, paid: 1 },
    ]);
  });

  it('is empty for no teams', () => {
    expect(ageGenderBreakdown(undefined)).toEqual([]);
  });
});
