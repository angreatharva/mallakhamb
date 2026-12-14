import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import OverallTeamChampionshipBoard from './OverallTeamChampionshipBoard';

const POLE = 'Pole Mallakhamb';
const group = (ageGroup, subtotal) => ({
  ageGroup, subtotal,
  apparatus: [{ apparatus: POLE, subtotal, counted: [{ playerId: `${ageGroup}-1`, playerName: `Athlete ${ageGroup}`, finalScore: subtotal }], dropped: [] }],
});
const teams = [
  { teamId: 'c', teamName: 'Complete Club', rank: 1, complete: true, teamSize: 4, countedPerApparatus: 3, totalScore: 50, gaps: [], ageGroups: [group('Under12', 25), group('Under14', 25)] },
  { teamId: 's', teamName: 'Short Club', rank: 2, complete: false, teamSize: 4, countedPerApparatus: 3, totalScore: 70,
    gaps: [{ ageGroup: 'Under14', apparatus: 'Rope Mallakhamb', have: 2, need: 3 }], ageGroups: [group('Under12', 70)] },
];

describe('OverallTeamChampionshipBoard', () => {
  it('marks complete and short teams, with a divider before the first short one', () => {
    render(<OverallTeamChampionshipBoard teams={teams} />);
    expect(screen.getByText('Complete')).toBeInTheDocument();
    expect(screen.getByText('Short in 1 place')).toBeInTheDocument();
    expect(screen.getByRole('separator')).toHaveTextContent('Short teams');
    const names = screen.getAllByText(/Club$/).map((n) => n.textContent);
    expect(names).toEqual(['Complete Club', 'Short Club']);
  });

  it('lists a short team\'s missing places', () => {
    render(<OverallTeamChampionshipBoard teams={teams} />);
    fireEvent.click(screen.getByText('Short Club'));
    expect(screen.getByText('Under 14 · Rope')).toBeInTheDocument();
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
  });

  it('draws no divider when no team is complete', () => {
    render(<OverallTeamChampionshipBoard teams={[{ ...teams[1], rank: 1 }]} />);
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('shows scores with two decimals', () => {
    render(<OverallTeamChampionshipBoard teams={[{ ...teams[0], totalScore: 50.4567 }]} />);
    expect(screen.getByText('50.46')).toBeInTheDocument();
    expect(screen.queryByText('50.457')).toBeNull();
  });

  it('says when scoring is still in progress', () => {
    render(<OverallTeamChampionshipBoard teams={teams} provisional />);
    expect(screen.getByText('Provisional — scoring in progress')).toBeInTheDocument();
  });
});
