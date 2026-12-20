/**
 * The coach dashboard's two tabs (user rule 2026-12-14): Team holds the squad
 * and its actions, Scores holds the results that used to sit at the bottom.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';

const meet = { _id: 'm1', name: 'State Meet', competitionTypes: ['competition_1'], apparatusConfig: {} };

vi.mock('@/services/api', () => ({
  coachAPI: {
    getDashboard: () => Promise.resolve({ data: { data: { team: { _id: 't1', name: 'Shivaji Club', players: [] } } } }),
    accountRequests: {},
    getFinals: vi.fn(),
  },
}));
vi.mock('../../contexts/CompetitionContext', () => ({
  useCompetition: () => ({ currentCompetition: meet, assignedCompetitions: [meet], switchCompetition: vi.fn(), isLoading: false }),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ logout: vi.fn() }) }));
vi.mock('../../hooks/useAgeGroups', () => ({
  useAgeGroups: () => [], useAgeGroupValues: () => [], ageGroupLabel: (v) => v,
}));
vi.mock('@/components/shell', () => ({ AppHeader: () => null }));
vi.mock('@/components/competition/CompetitionDisplay', () => ({ default: () => null }));
vi.mock('@/components/competition/CompetitionLockBanner', () => ({ default: () => null }));
vi.mock('@/components/competition/CompetitionSelector', () => ({ default: () => null }));
vi.mock('@/components/account/AccountRequestsPanel', () => ({ default: () => null }));
vi.mock('@/components/coach/CoCoachesPanel', () => ({ default: () => null }));
vi.mock('@/components/finals/QualifiedFinals', () => ({ default: () => <p>Qualified finals</p> }));
vi.mock('@/components/performance/PerformancePanel', () => ({ default: ({ title }) => <p>{title}</p> }));

const { default: CoachDashboard } = await import('./CoachDashboard');

const Where = () => <p data-testid="search">{useLocation().search}</p>;
const at = (url) => render(
  <MemoryRouter initialEntries={[url]}>
    <Routes><Route path="/coach/dashboard" element={<><CoachDashboard /><Where /></>} /></Routes>
  </MemoryRouter>
);

describe('Coach dashboard tabs', () => {
  it('opens on Team with the squad actions, and no scores', async () => {
    at('/coach/dashboard');
    expect(await screen.findByRole('tab', { name: 'Team', selected: true })).toBeInTheDocument();
    for (const action of ['Save Team', 'Add Player', 'Register Player', 'Pay Fees']) {
      expect(screen.getByRole('button', { name: new RegExp(action) })).toBeInTheDocument();
    }
    expect(screen.queryByText('Team Performance')).toBeNull();
  });

  it('Scores shows the results and keeps the tab in the URL', async () => {
    at('/coach/dashboard');
    fireEvent.click(await screen.findByRole('tab', { name: 'Scores' }));
    expect(screen.getByText('Team Performance')).toBeInTheDocument();
    expect(screen.getByText('Qualified finals')).toBeInTheDocument();
    // The team block (with its actions) sits above the tabs, so it stays on every tab.
    expect(screen.getByRole('button', { name: /Pay Fees/ })).toBeInTheDocument();
    expect(screen.queryByText('Total Players')).toBeNull();
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=scores');
  });

  it('a refresh on ?tab=scores stays on Scores', async () => {
    at('/coach/dashboard?tab=scores');
    expect(await screen.findByRole('tab', { name: 'Scores', selected: true })).toBeInTheDocument();
  });
});
