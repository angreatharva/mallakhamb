import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AgeGenderTable } from './UnifiedDashboard';

describe('AgeGenderTable', () => {
  it('lists each age group + gender with players, paid, not paid and a total row', () => {
    render(<AgeGenderTable rows={[
      { ageGroup: 'Under10', gender: 'Female', total: 39, paid: 15 },
      { ageGroup: 'Under10', gender: 'Male', total: 25, paid: 5 },
    ]} />);
    const rows = screen.getAllByRole('row');
    expect(within(rows[1]).getByText('Girls')).toBeTruthy();
    expect(within(rows[1]).getByText('24')).toBeTruthy(); // not paid
    expect(within(rows[3]).getByText('Total')).toBeTruthy();
    expect(within(rows[3]).getByText('64')).toBeTruthy();
    expect(within(rows[3]).getByText('20')).toBeTruthy();
  });

  it('renders nothing without rows', () => {
    const { container } = render(<AgeGenderTable rows={[]} />);
    expect(container.innerHTML).toBe('');
  });
});
