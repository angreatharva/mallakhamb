/**
 * Panel Review as the Senior Judge, with the panel feed driven by hand the
 * way the socket drives it — no page refresh anywhere in these tests.
 *
 *   - a mismatch that arrives over the feed opens the popup;
 *   - a dismissed mismatch re-opens when a slip changes and still disagrees;
 *   - a mismatch resolved over the feed closes the popup (never empty);
 *   - a tolerance breach: Understood → "Final Submit with Base Score".
 */
import { render, screen, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const feed = vi.hoisted(() => ({ push: null, me: 'Senior Judge' }));
const api = vi.hoisted(() => ({ saveScore: null, restoreJudgeEdits: null }));

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ state: {}, pathname: '/judge/scoring/panel-review' }),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ logout: vi.fn() }) }));
vi.mock('../../contexts/CompetitionContext', () => ({
  useCompetition: () => ({ clearCompetitionContext: vi.fn() }),
}));
vi.mock('@/hooks/useResponsive', () => ({ useReducedMotion: () => true }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/services/public/judge.api', () => {
  api.saveScore = vi.fn().mockResolvedValue({ data: {} });
  api.restoreJudgeEdits = vi.fn().mockResolvedValue({ data: {} });
  return {
    judgeAPI: {
      saveScore: (...a) => api.saveScore(...a),
      restoreJudgeEdits: (...a) => api.restoreJudgeEdits(...a),
    },
  };
});
vi.mock('./useJudgePanelData', async () => {
  const { useState } = await import('react');
  const SEATS = ['Senior Judge', 'Judge 1', 'Judge 2', 'Judge 3', 'Judge 4'];
  return {
    useJudgeSession: () => ({
      activeSessionData: {},
      selectedTeam: { _id: 't1', name: 'Team' },
      selectedPlayer: { _id: 'p1', name: 'Athlete' },
      selectedCompetitionType: 'competition_1',
      selectedApparatus: 'Pole Mallakhamb',
      selectedGender: 'Male',
      selectedAgeGroup: 'Under14',
    }),
    useJudgeInfo: () => ({ name: 'Chief', judgeType: feed.me, competition: 'c1' }),
    useJudgePanelData: () => {
      const [state, setState] = useState({ panelScores: {}, size: 3 });
      feed.push = setState;
      const { panelScores, size } = state;
      const count = Object.keys(panelScores).length;
      return {
        panelScores,
        setPanelScores: vi.fn(),
        judgeNameMap: {},
        finalized: false,
        setFinalized: vi.fn(),
        socket: null,
        isConnected: true,
        // The seat the panel hook resolves (bug fix 2026-11-08).
        mySeat: { judgeType: feed.me, gender: 'Male', ageGroup: 'Under14' }, myJudgeType: feed.me, seatReady: true,
        panelScoresCount: count,
        effectivePanelSize: size,
        orderedPanelEntries: SEATS.filter((jt) => panelScores[jt]).map((jt) => [jt, panelScores[jt]]),
        allPanelSubmitted: count >= size,
        isSeniorJudge: feed.me === 'Senior Judge',
        scoreId: 's1',
        refetchScores: vi.fn(),
      };
    },
    resolveJudgeSeat: (judgeInfo) => judgeInfo,
  };
});

import JudgePanelReview from './JudgePanelReview';

const slip = (judgeType, difficulty, combination, score) => ({
  judgeType,
  score,
  breakdown: {
    difficulty: { aClass: 0, bClass: 0, cClass: 0, total: difficulty },
    combination: { checked: {}, total: combination },
    execution: 0,
    bonus: 0,
    detailed: false,
  },
});
const push = (panelScores, size = 3) => act(() => feed.push({ panelScores, size }));
const mismatchPopup = () => screen.queryByText('Score Mismatch Detected');
const tolerancePopup = () => screen.queryByText('Tolerance Limit Exceeded');

describe('Panel Review — alerts follow the live feed', () => {
  beforeEach(() => {
    window.scrollTo = vi.fn();
    api.saveScore?.mockClear();
  });

  it('opens, re-opens and closes the mismatch popup without a refresh', async () => {
    render(<JudgePanelReview />);
    push({
      'Senior Judge': slip('Senior Judge', 2.4, 1.6, 8),
      'Judge 1': slip('Judge 1', 2.4, 1.6, 8),
    });
    expect(mismatchPopup()).toBeNull();

    // J2 arrives over the socket, disagreeing on difficulty → popup opens.
    push({
      'Senior Judge': slip('Senior Judge', 2.4, 1.6, 8),
      'Judge 1': slip('Judge 1', 2.4, 1.6, 8),
      'Judge 2': slip('Judge 2', 3.2, 1.6, 8.8),
    });
    expect(mismatchPopup()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Understood — Call Judges' }));
    expect(mismatchPopup()).toBeNull();

    // J2 resubmits, still wrong → it comes back, though it was dismissed.
    push({
      'Senior Judge': slip('Senior Judge', 2.4, 1.6, 8),
      'Judge 1': slip('Judge 1', 2.4, 1.6, 8),
      'Judge 2': slip('Judge 2', 3.0, 1.6, 8.6),
    });
    expect(mismatchPopup()).not.toBeNull();

    // J2 fixes it over the socket while the popup is open → it closes; no
    // empty "Score Mismatch Detected" is left behind.
    push({
      'Senior Judge': slip('Senior Judge', 2.4, 1.6, 8),
      'Judge 1': slip('Judge 1', 2.4, 1.6, 8),
      'Judge 2': slip('Judge 2', 2.4, 1.6, 8),
    });
    expect(mismatchPopup()).toBeNull();
    expect(screen.queryByText(/mismatch detected/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Final Submit' })).toBeEnabled();
  });

  it('tolerance: after Understood the button is "Final Submit with Base Score" and submits it', async () => {
    render(<JudgePanelReview />);
    // Evaluators 8.40 ×4 against a chief of 9.40: avg 8.40, gap 1.00 > ±0.20,
    // base score (8.40 + 9.40) ÷ 2 = 8.90.
    push({
      'Senior Judge': slip('Senior Judge', 3.8, 1.6, 9.4),
      'Judge 1': slip('Judge 1', 3.8, 1.6, 8.4),
      'Judge 2': slip('Judge 2', 3.8, 1.6, 8.4),
      'Judge 3': slip('Judge 3', 3.8, 1.6, 8.4),
      'Judge 4': slip('Judge 4', 3.8, 1.6, 8.4),
    }, 5);
    expect(tolerancePopup()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Understood — Dismiss' }));
    expect(tolerancePopup()).toBeNull();

    const submit = screen.getByRole('button', { name: 'Final Submit with Base Score 8.90' });
    expect(submit).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Final Submit' })).toBeNull();

    await act(async () => { fireEvent.click(submit); });
    expect(api.saveScore).toHaveBeenCalledTimes(1);
    const [payload] = api.saveScore.mock.calls[0];
    expect(payload.isFinalSubmit).toBe(true);
    expect(payload.playerScores[0].finalScore).toBe(8.9);
    expect(payload.playerScores[0].baseScoreApplied).toBe(true);
  });
});

describe('Panel Review — Edit My Score shows one edit fewer than allowed (owner, 2026-11-17)', () => {
  const mine = (editCount) => ({ 'Senior Judge': { ...slip('Senior Judge', 2.4, 1.6, 8), editCount } });
  const label = () => screen.getByTestId('edits-left');
  const editButton = () => screen.getByRole('button', { name: /Edit My Score/ });

  it.each([
    [0, '2 of 2 edits left'],
    [1, '1 of 2 edits left'],
    [2, '0 of 2 edits left'],
  ])('%i edits used reads "%s", and the button still works', (used, text) => {
    window.scrollTo = vi.fn();
    render(<JudgePanelReview />);
    push(mine(used));
    expect(label()).toHaveTextContent(text);
    expect(editButton()).not.toBeDisabled();
  });

  it('the button sits on the judge’s own score card (user, 2026-11-23)', () => {
    window.scrollTo = vi.fn();
    render(<JudgePanelReview />);
    push(mine(1));
    const card = screen.getByText('You').closest('.rounded-2xl');
    expect(card).toContainElement(editButton());
    expect(card).toContainElement(label());
  });

  it('all 3 used: no edits left, the button is off', () => {
    window.scrollTo = vi.fn();
    render(<JudgePanelReview />);
    push(mine(3));
    expect(label()).toHaveTextContent('No edits left');
    expect(editButton()).toBeDisabled();
  });
});

describe('Panel Review — Senior Judge unlocks used-up edits (user rule 2026-11-23)', () => {
  const panel = (srUsed, j1Used) => ({
    'Senior Judge': { ...slip('Senior Judge', 2.4, 1.6, 8), editCount: srUsed },
    'Judge 1': { ...slip('Judge 1', 2.4, 1.6, 8), editCount: j1Used },
  });

  beforeEach(() => {
    window.scrollTo = vi.fn();
    api.restoreJudgeEdits.mockClear();
  });

  it('no Unlock button while any edit is left', () => {
    render(<JudgePanelReview />);
    push(panel(2, 2));
    expect(screen.queryByRole('button', { name: /Unlock edits for/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Unlock my edits' })).toBeNull();
  });

  it("unlocks another judge's edits once all 3 are used", async () => {
    render(<JudgePanelReview />);
    push(panel(0, 3));
    expect(screen.queryByRole('button', { name: 'Unlock my edits' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Unlock edits for Judge 1' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('2 edits back');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Unlock' })); });
    expect(api.restoreJudgeEdits).toHaveBeenCalledWith('s1', 'p1', { apparatus: 'Pole Mallakhamb', judgeType: 'Judge 1' });
  });

  it("unlocks the Senior Judge's own edits once all 3 are used", async () => {
    render(<JudgePanelReview />);
    push(panel(3, 0));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock my edits' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('2 edits back');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Unlock' })); });
    expect(api.restoreJudgeEdits).toHaveBeenCalledWith('s1', 'p1', { apparatus: 'Pole Mallakhamb', judgeType: 'Senior Judge' });
  });
});

// User rule 2026-12-12: an Originality award is shown to the other side of the
// panel first — before the mismatch and tolerance popups — and never blocks.
describe('Panel Review — Originality popup', () => {
  const withBonus = (entry) => ({ ...entry, breakdown: { ...entry.breakdown, bonus: 0.2 } });
  const originalityPopup = () => screen.queryByText('Originality Awarded');
  const dismiss = () => fireEvent.click(screen.getAllByRole('button', { name: /^Understood/ })[0]);
  beforeEach(() => {
    window.scrollTo = vi.fn();
    feed.me = 'Senior Judge';
  });

  it('Senior Judge: a panel judge\'s award pops up with no mismatch, and Final Submit stays open', () => {
    render(<JudgePanelReview />);
    push({
      'Senior Judge': slip('Senior Judge', 2.4, 1.6, 8),
      'Judge 1': slip('Judge 1', 2.4, 1.6, 8),
      'Judge 2': withBonus(slip('Judge 2', 2.4, 1.6, 8.2)),
    });
    expect(originalityPopup()).not.toBeNull();
    expect(screen.getByTestId('originality-award-Judge 2')).toHaveTextContent('J2: +0.20');
    dismiss();
    expect(originalityPopup()).toBeNull();
    expect(screen.getByText(/Originality considered — J2 \+0\.20/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Final Submit' })).toBeEnabled();
    // The strip re-opens it.
    fireEvent.click(screen.getByText(/Originality considered/));
    expect(originalityPopup()).not.toBeNull();
  });

  it('Senior Judge: their own award alone shows nothing', () => {
    render(<JudgePanelReview />);
    push({
      'Senior Judge': withBonus(slip('Senior Judge', 2.4, 1.6, 8.2)),
      'Judge 1': slip('Judge 1', 2.4, 1.6, 8),
    });
    expect(originalityPopup()).toBeNull();
    expect(screen.queryByText(/Originality considered/)).toBeNull();
  });

  it('comes before the mismatch popup', () => {
    render(<JudgePanelReview />);
    push({
      'Senior Judge': slip('Senior Judge', 2.4, 1.6, 8),
      'Judge 1': withBonus(slip('Judge 1', 2.4, 1.6, 8.2)),
      'Judge 2': slip('Judge 2', 3.2, 1.6, 8.8),
    });
    expect(originalityPopup()).not.toBeNull();
    expect(mismatchPopup()).toBeNull();
    dismiss();
    expect(mismatchPopup()).not.toBeNull();
  });

  it('comes before the tolerance popup', () => {
    render(<JudgePanelReview />);
    push({
      'Senior Judge': slip('Senior Judge', 3.8, 1.6, 9.4),
      'Judge 1': withBonus(slip('Judge 1', 3.8, 1.6, 8.4)),
      'Judge 2': slip('Judge 2', 3.8, 1.6, 8.4),
      'Judge 3': slip('Judge 3', 3.8, 1.6, 8.4),
      'Judge 4': slip('Judge 4', 3.8, 1.6, 8.4),
    }, 5);
    expect(originalityPopup()).not.toBeNull();
    expect(tolerancePopup()).toBeNull();
    dismiss();
    expect(tolerancePopup()).not.toBeNull();
  });

  it('panel judge: the Senior Judge\'s award pops up; another judge\'s does not', () => {
    feed.me = 'Judge 1';
    render(<JudgePanelReview />);
    push({
      'Senior Judge': slip('Senior Judge', 2.4, 1.6, 8),
      'Judge 1': slip('Judge 1', 2.4, 1.6, 8),
      'Judge 2': withBonus(slip('Judge 2', 2.4, 1.6, 8.2)),
    });
    expect(originalityPopup()).toBeNull();
    push({
      'Senior Judge': withBonus(slip('Senior Judge', 2.4, 1.6, 8.2)),
      'Judge 1': slip('Judge 1', 2.4, 1.6, 8),
      'Judge 2': withBonus(slip('Judge 2', 2.4, 1.6, 8.2)),
    });
    expect(originalityPopup()).not.toBeNull();
    expect(screen.getByTestId('originality-award-Senior Judge')).toBeInTheDocument();
    expect(screen.queryByTestId('originality-award-Judge 2')).toBeNull();
  });
});
