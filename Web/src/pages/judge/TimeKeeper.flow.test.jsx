/**
 * Time Keeper → Scorer, both screens against one fake socket.
 *
 *   - The Time Keeper's Stop sends exactly the seconds on the display.
 *   - The Scorer's sheet fills that athlete's Time from it (deduction and all),
 *     and fills the Time Keeper and Scorer names itself.
 *   - The Scorer's sheet no longer lists the judges panel, and no longer
 *     repeats the team and apparatus under every athlete's name.
 */
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => {
  const handlers = {};
  const socket = {
    connected: true,
    emit: vi.fn(),
    on: (event, fn) => { (handlers[event] ||= []).push(fn); },
    off: (event, fn) => { handlers[event] = (handlers[event] || []).filter((f) => f !== fn); },
    disconnect: vi.fn(),
    fire: (event, data) => (handlers[event] || []).forEach((fn) => fn(data)),
    reset: () => { Object.keys(handlers).forEach((k) => delete handlers[k]); },
  };
  return { socket, navigate: () => {}, state: { location: null, judge: null, judges: null, teamScores: null } };
});

vi.mock('socket.io-client', () => ({ io: () => h.socket }));
// Stable, like the real hook: both pages have effects that depend on it.
// The running-order hook opens its own socket and API read; its ordering
// has its own test (useRunningOrder.test.jsx).
vi.mock('./useRunningOrder', () => ({
  useRunningOrder: () => ({ teams: new Map(), players: new Map() }),
  useOrderedTeamRows: (rows) => rows,
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => h.navigate,
  useLocation: () => ({ state: h.state.location, pathname: '/judge/scoring' }),
}));
vi.mock('@/utils/auth/secureStorage', () => ({
  secureStorage: {
    getItem: (key) => (key === 'judge_user' ? JSON.stringify(h.state.judge) : 'token'),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));
vi.mock('@/hooks/useCompetitionLock', () => ({ useCompetitionLock: () => ({ locked: false }) }));
vi.mock('@/components/competition/CompetitionLockBanner', () => ({ default: () => null }));
vi.mock('@/services/user/admin.api', () => ({
  createAdminAPI: () => ({
    getJudges: () => Promise.resolve({ data: { data: h.state.judges || [
      { _id: 's1', judgeType: 'Senior Judge', name: 'Ravi Gaikwad', email: 'ravi.g@gmail.com', apparatus: 'Rope Mallakhamb' },
      { _id: 's2', judgeType: 'Judge 1', name: 'Yatin Nachre', email: 'yatin.n@gmail.com', apparatus: 'Rope Mallakhamb' },
      { _id: 's3', judgeType: 'Judge 2', name: 'Swapnil Chaugole', email: 'swapnil.c@gmail.com', apparatus: 'Rope Mallakhamb' },
      { _id: 's6', judgeType: 'Scorer', name: 'Asha Patil', apparatus: 'Rope Mallakhamb' },
      { _id: 's7', judgeType: 'Time Keeper', name: 'Kiran More', apparatus: 'Rope Mallakhamb' },
    ] } }),
    getAllJudgesSummary: () => Promise.resolve({ data: { data: { summary: [] } } }),
    getTeamScores: () => (h.state.teamScores ? h.state.teamScores() : Promise.resolve({ data: { data: [] } })),
    saveScores: vi.fn(),
  }),
}));

import TimeKeeperScoring from './TimeKeeperScoring';
import ScorerScoring from './ScorerScoring';

const TEAM = {
  _id: 'team-a',
  name: 'SGAM-TRIALS-TEAM-A',
  coach: { name: 'Sandeep Kadam' },
  players: [
    { player: { _id: 'p1', firstName: 'Riya', lastName: 'Mane', gender: 'Female' }, ageGroup: 'Above16', apparatus: { competition_1: ['Rope Mallakhamb'] } },
    { player: { _id: 'p2', firstName: 'Purva', lastName: 'Thorat', gender: 'Female' }, ageGroup: 'Above16', apparatus: { competition_1: ['Rope Mallakhamb'] } },
  ],
};

const SESSION = {
  selectedTeam: TEAM,
  selectedCompetitionType: { value: 'competition_1', label: 'Competition I' },
  apparatus: 'Rope Mallakhamb',
  gender: 'Female',
  ageGroup: 'Above16',
};

const seat = (judgeType) => ({
  judgeType, gender: 'Female', ageGroup: 'Above16', competitionTypes: ['competition_1'], apparatus: 'Rope Mallakhamb',
});

beforeEach(() => {
  h.socket.reset();
  h.socket.emit.mockClear();
  sessionStorage.clear();
  localStorage.clear();
  h.state.judges = null;
  h.state.teamScores = null;
});

describe('Time Keeper screen', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    h.state.judge = { name: 'Kiran More', ...seat('Time Keeper'), allAssignments: [seat('Time Keeper')] };
    h.state.location = { ...SESSION, isTimeKeeper: true };
  });
  afterEach(() => vi.useRealTimers());

  it('counts in seconds and sends exactly the stopped time for the chosen athlete', () => {
    render(<TimeKeeperScoring />);
    act(() => h.socket.fire('connect'));

    fireEvent.click(screen.getByRole('button', { name: /Start/ }));
    act(() => { vi.advanceTimersByTime(92_600); });
    expect(screen.getByTestId('timer-seconds')).toHaveTextContent('92');

    fireEvent.click(screen.getByRole('button', { name: /Stop/ }));

    expect(h.socket.emit).toHaveBeenCalledWith('time_record', {
      roomId: 'scoring_Female_Above16_competition_1',
      playerId: 'p1',
      teamId: 'team-a',
      apparatus: 'Rope Mallakhamb',
      seconds: 92,
      pauses: 0,
      pausedSeconds: 0,
    });
  });

  it('says sent only once the Scorer took it, and can send again after Next', () => {
    render(<TimeKeeperScoring />);
    act(() => h.socket.fire('connect'));
    fireEvent.click(screen.getByRole('button', { name: /Start/ }));
    act(() => { vi.advanceTimersByTime(70_000); });
    fireEvent.click(screen.getByRole('button', { name: /Stop/ }));
    expect(screen.queryByText(/Sent to the Scorer/)).not.toBeInTheDocument();

    // On to the next athlete, then back to the one nobody received.
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('button', { name: /send again/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Riya Mane/ }));
    h.socket.emit.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /send again/ }));
    expect(h.socket.emit).toHaveBeenCalledWith('time_record', expect.objectContaining({ playerId: 'p1', seconds: 70 }));

    // The server's old relay answer is not proof: still unsent.
    act(() => h.socket.fire('time_recorded', { ack: true, playerId: 'p1', apparatus: 'Rope Mallakhamb', seconds: 70 }));
    expect(screen.getByRole('button', { name: /send again/ })).toBeInTheDocument();
    act(() => h.socket.fire('time_received', { playerId: 'p1', apparatus: 'Rope Mallakhamb', seconds: 70 }));
    expect(screen.queryByRole('button', { name: /send again/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('sent to the Scorer')).toBeInTheDocument();
  });

  it('sends how often and how long the clock was paused', () => {
    render(<TimeKeeperScoring />);
    act(() => h.socket.fire('connect'));
    fireEvent.click(screen.getByRole('button', { name: /Start/ }));
    act(() => { vi.advanceTimersByTime(30_000); });
    fireEvent.click(screen.getByRole('button', { name: /Pause/ }));
    act(() => { vi.advanceTimersByTime(4_000); });
    fireEvent.click(screen.getByRole('button', { name: /Resume/ }));
    act(() => { vi.advanceTimersByTime(10_000); });
    fireEvent.click(screen.getByRole('button', { name: /Pause/ }));
    act(() => { vi.advanceTimersByTime(3_000); });
    fireEvent.click(screen.getByRole('button', { name: /Resume/ }));
    act(() => { vi.advanceTimersByTime(25_000); });
    fireEvent.click(screen.getByRole('button', { name: /Stop/ }));
    expect(h.socket.emit).toHaveBeenCalledWith('time_record', expect.objectContaining({
      seconds: 65, pauses: 2, pausedSeconds: 7,
    }));
  });

  it('shows the stopwatch first, then the athletes', () => {
    render(<TimeKeeperScoring />);
    const clock = screen.getByText('SECONDS');
    const athletes = screen.getByText('Athletes');
    // DOCUMENT_POSITION_FOLLOWING: the athletes come after the clock.
    expect(clock.compareDocumentPosition(athletes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('pausing holds the clock', () => {
    render(<TimeKeeperScoring />);
    act(() => h.socket.fire('connect'));
    fireEvent.click(screen.getByRole('button', { name: /Start/ }));
    act(() => { vi.advanceTimersByTime(30_000); });
    fireEvent.click(screen.getByRole('button', { name: /Pause/ }));
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(screen.getByTestId('timer-seconds')).toHaveTextContent('30');
    fireEvent.click(screen.getByRole('button', { name: /Resume/ }));
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(screen.getByTestId('timer-seconds')).toHaveTextContent('35');
  });
});

describe('Scorer sheet', () => {
  beforeEach(() => {
    h.state.judge = { name: 'Asha Patil', ...seat('Scorer'), allAssignments: [seat('Scorer')] };
    h.state.location = { ...SESSION, isScorer: true };
  });

  const loaded = async () => {
    render(<ScorerScoring />);
    await screen.findByText('Riya Mane');
    // The names are auto-filled only once the sheet has finished loading.
    await waitFor(() => expect(screen.getByLabelText(/^Scorer/)).toHaveValue('Asha Patil'));
  };

  it('fills the athlete\'s Time from the Time Keeper, with its deduction', async () => {
    await loaded();
    act(() => h.socket.fire('time_recorded', {
      playerId: 'p1', teamId: 'team-a', apparatus: 'Rope Mallakhamb', seconds: 95, timeKeeperName: 'Kiran More',
    }));

    await waitFor(() => expect(screen.getAllByPlaceholderText('00:00')[0]).toHaveValue('95'));
    // 5 s over 90 → the time deduction is filled like a typed time.
    const deduction = screen.getAllByDisplayValue(/^0\.\d0$/);
    expect(deduction.length).toBeGreaterThan(0);
  });

  it('shows the Time Keeper\'s pauses in amber next to the time', async () => {
    await loaded();
    expect(screen.queryByTestId('time-paused')).toBeNull();
    act(() => h.socket.fire('time_recorded', {
      playerId: 'p1', teamId: 'team-a', apparatus: 'Rope Mallakhamb', seconds: 70, pauses: 2, pausedSeconds: 7,
    }));
    expect(await screen.findByTestId('time-paused')).toHaveTextContent('Paused ×2 · 7 s');
    // A fresh time with no pause clears the tag.
    act(() => h.socket.fire('time_recorded', {
      playerId: 'p1', teamId: 'team-a', apparatus: 'Rope Mallakhamb', seconds: 72, pauses: 0, pausedSeconds: 0,
    }));
    await waitFor(() => expect(screen.queryByTestId('time-paused')).toBeNull());
  });

  it('keeps a time that arrives while the sheet is still loading', async () => {
    render(<ScorerScoring />);
    // Fired before the saved scores have loaded — the moment that used to be
    // wiped by the load resetting every row.
    act(() => h.socket.fire('time_recorded', {
      playerId: 'p2', teamId: 'team-a', apparatus: 'Rope Mallakhamb', seconds: 84,
    }));
    await screen.findByText('Purva Thorat');
    await waitFor(() => expect(screen.getAllByPlaceholderText('00:00')[1]).toHaveValue('84'));
  });

  it('a time short of 60 s costs nothing', async () => {
    await loaded();
    act(() => h.socket.fire('time_recorded', {
      playerId: 'p1', teamId: 'team-a', apparatus: 'Rope Mallakhamb', seconds: 55,
    }));
    await waitFor(() => expect(screen.getAllByPlaceholderText('00:00')[0]).toHaveValue('55'));
    // Short of 60 s is no longer deducted (user rule 2026-12-12).
    expect(screen.queryAllByDisplayValue('0.30')).toHaveLength(0);
    expect(screen.queryAllByDisplayValue('0.20')).toHaveLength(0);
  });

  it('tells the Time Keeper it took the time, and only for its own athletes', async () => {
    await loaded();
    const time = { playerId: 'p1', teamId: 'team-a', apparatus: 'Rope Mallakhamb', seconds: 71 };
    act(() => h.socket.fire('time_recorded', { ...time, teamId: 'team-b' }));
    expect(h.socket.emit).not.toHaveBeenCalledWith('time_received', expect.anything());
    act(() => h.socket.fire('time_recorded', time));
    expect(h.socket.emit).toHaveBeenCalledWith('time_received', { roomId: 'scoring_Female_Above16_competition_1', ...time });
  });

  describe('after a dropped connection', () => {
    const saved = (judge1) => () => Promise.resolve({ data: { success: true, data: [{
      _id: 'team-a',
      scoreMetadata: { _id: 'sheet', remarks: 'old remark' },
      scores: [{ playerId: 'p1', apparatus: 'Rope Mallakhamb', judgeScores: { judge1 }, judgeSlips: [] }],
    }] } });
    const mark = () => screen.getByLabelText('Riya Mane, Judge 1');

    it('re-reads the marks it missed, keeping an unsaved time', async () => {
      await loaded();
      act(() => h.socket.fire('connect'));
      act(() => h.socket.fire('time_recorded', { playerId: 'p1', teamId: 'team-a', apparatus: 'Rope Mallakhamb', seconds: 77 }));
      act(() => h.socket.fire('disconnect'));
      h.state.teamScores = saved(8.4);
      act(() => h.socket.fire('connect'));
      await waitFor(() => expect(mark()).toHaveValue('8.4'));
      expect(screen.getByLabelText('Riya Mane, Time')).toHaveValue('77');
    });

    it('keeps the marks on screen when the re-read fails too', async () => {
      h.state.teamScores = saved(8.4);
      await loaded();
      await waitFor(() => expect(mark()).toHaveValue('8.4'));
      act(() => h.socket.fire('connect'));
      const failing = vi.fn(() => Promise.reject(new Error('Network Error')));
      h.state.teamScores = failing;
      await act(async () => { h.socket.fire('connect'); });
      expect(failing).toHaveBeenCalled();
      expect(mark()).toHaveValue('8.4');
    });

    it('a live mark beats a re-read that started before it', async () => {
      await loaded();
      act(() => h.socket.fire('connect'));
      let answer;
      h.state.teamScores = () => new Promise((resolve) => { answer = resolve; });
      act(() => h.socket.fire('connect'));
      const stale = await saved(7)();
      h.state.teamScores = saved(9);
      act(() => h.socket.fire('score_updated', { playerId: 'p1', apparatus: 'Rope Mallakhamb', judgeType: 'Judge 1', score: 9 }));
      await act(async () => { answer(stale); });
      await waitFor(() => expect(mark()).toHaveValue('9'));
    });
  });

  it('ignores a time meant for another team', async () => {
    await loaded();
    act(() => h.socket.fire('time_recorded', {
      playerId: 'p1', teamId: 'team-b', apparatus: 'Rope Mallakhamb', seconds: 88,
    }));
    expect(screen.getAllByPlaceholderText('00:00')[0]).toHaveValue('');
  });

  it('fills the Time Keeper and Scorer names itself', async () => {
    await loaded();
    await waitFor(() => expect(screen.getByLabelText(/Time Keeper/)).toHaveValue('Kiran More'));
    expect(screen.getByLabelText(/^Scorer/)).toHaveValue('Asha Patil');
  });

  it('no longer lists the judges panel or repeats the team under each name', async () => {
    await loaded();
    expect(screen.queryByText('Judges Panel')).not.toBeInTheDocument();
    expect(screen.queryByText('ravi.g@gmail.com')).not.toBeInTheDocument();
    // The team is named once, at the top — not under every athlete.
    expect(screen.getAllByText(/SGAM-TRIALS-TEAM-A/)).toHaveLength(1);
  });
});

describe('Stopwatch face', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    h.state.judge = { name: 'Kiran More', ...seat('Time Keeper'), allAssignments: [seat('Time Keeper')] };
    h.state.location = { ...SESSION, isTimeKeeper: true };
  });
  afterEach(() => vi.useRealTimers());

  it('draws the analog dial: 5…60 numerals and a seconds-only readout', () => {
    render(<TimeKeeperScoring />);
    for (const n of [5, 30, 55, 60]) {
      expect(screen.getAllByText(String(n)).length).toBeGreaterThan(0);
    }
    expect(screen.getByText('SECONDS')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Stopwatch at 0 seconds' })).toBeInTheDocument();
  });

  it('the right button runs the clock and the left one ends it', () => {
    render(<TimeKeeperScoring />);
    act(() => h.socket.fire('connect'));
    // Idle: Reset (disabled) and Start
    expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    // Running: Stop and Pause
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled();
    act(() => { vi.advanceTimersByTime(61_000); });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    // Stopped: Reset and Next
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    expect(screen.getByTestId('timer-seconds')).toHaveTextContent('61');
  });
});

describe('one person as both Scorer and Time Keeper', () => {
  // The dashboard's role popup decides which screen they get. Having picked
  // Scorer, it is the plain sheet — the stopwatch is the Time Keeper's screen.
  beforeEach(() => {
    h.state.judge = {
      name: 'Asha Patil', ...seat('Scorer'),
      allAssignments: [seat('Scorer'), seat('Time Keeper')],
    };
    h.state.location = { ...SESSION, isScorer: true };
  });

  it('as Scorer: the sheet, with no stopwatch on it', async () => {
    render(<ScorerScoring />);
    await screen.findByText('Riya Mane');
    await waitFor(() => expect(screen.getByLabelText(/^Scorer/)).toHaveValue('Asha Patil'));
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
  });

  it('as Scorer: still receives times sent from the Time Keeper screen', async () => {
    render(<ScorerScoring />);
    await screen.findByText('Riya Mane');
    act(() => h.socket.fire('time_recorded', {
      playerId: 'p1', teamId: 'team-a', apparatus: 'Rope Mallakhamb', seconds: 88,
    }));
    await waitFor(() => expect(screen.getAllByPlaceholderText('00:00')[0]).toHaveValue('88'));
  });

  it('as Time Keeper: the stopwatch screen', () => {
    h.state.location = { ...SESSION, isTimeKeeper: true };
    render(<TimeKeeperScoring />);
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
    expect(screen.getByText('SECONDS')).toBeInTheDocument();
  });
});

// User rules 2026-11-07: on the Scorer's sheet the judges' marks are view-only
// (only the Time is the Scorer's), each athlete's time can be locked once they
// have performed, and a tolerance hit pops up as it does for the Senior Judge.
describe('Scorer sheet — view-only marks and time locks', () => {
  beforeEach(() => {
    h.state.judge = { name: 'Asha Patil', ...seat('Scorer'), allAssignments: [seat('Scorer')] };
    h.state.location = { ...SESSION, isScorer: true };
  });

  const loaded = async () => {
    render(<ScorerScoring />);
    await screen.findByText('Riya Mane');
    await waitFor(() => expect(screen.getByLabelText(/^Scorer/)).toHaveValue('Asha Patil'));
  };
  const time = (name) => screen.getByLabelText(`${name}, Time`);
  const recordTime = (playerId, seconds) => act(() => h.socket.fire('time_recorded', {
    playerId, teamId: 'team-a', apparatus: 'Rope Mallakhamb', seconds,
  }));

  // User rule 2026-11-08: the Other Deduction is the Scorer's too.
  it('draws every judge mark and the time deduction read-only; Time and Other Deduction are editable', async () => {
    await loaded();
    expect(time('Riya Mane')).toBeEnabled();
    expect(screen.getByLabelText('Riya Mane, Other deduction')).toBeEnabled();
    for (const cell of ['Senior Judge', 'Judge 1', 'Judge 2', 'Time deduction']) {
      expect(screen.getByLabelText(`Riya Mane, ${cell}`)).toBeDisabled();
    }
  });

  it('takes an Other Deduction up to 10.00, and locks it with the time', async () => {
    await loaded();
    const other = () => screen.getByLabelText('Riya Mane, Other deduction');
    fireEvent.change(other(), { target: { value: '0.5' } });
    expect(other()).toHaveValue('0.5');
    fireEvent.change(other(), { target: { value: '12' } });
    expect(other()).toHaveValue('0.5');

    recordTime('p1', 75);
    await waitFor(() => expect(time('Riya Mane')).toHaveValue('75'));
    fireEvent.click(screen.getByRole('button', { name: 'Lock time for Riya Mane' }));
    expect(other()).toBeDisabled();

    // A reload of the saved sheet keeps what was locked.
    act(() => h.socket.fire('scores_saved_notification', {}));
    await screen.findByText('Riya Mane');
    await waitFor(() => expect(other()).toHaveValue('0.5'));
  });

  it('still shows a judge\'s mark arriving over the socket', async () => {
    await loaded();
    act(() => h.socket.fire('score_updated', {
      playerId: 'p1', apparatus: 'Rope Mallakhamb', judgeType: 'Judge 1', score: 8.5,
    }));
    await waitFor(() => expect(screen.getByLabelText('Riya Mane, Judge 1')).toHaveValue('8.5'));
  });

  it('a locked time ignores a later Time Keeper reading and survives a reload', async () => {
    await loaded();
    recordTime('p1', 75);
    await waitFor(() => expect(time('Riya Mane')).toHaveValue('75'));

    fireEvent.click(screen.getByRole('button', { name: 'Lock time for Riya Mane' }));
    expect(screen.getByRole('button', { name: 'Unlock time for Riya Mane' })).toHaveAttribute('aria-pressed', 'true');
    expect(time('Riya Mane')).toBeDisabled();

    // A late stopwatch reading for her is ignored…
    recordTime('p1', 95);
    expect(time('Riya Mane')).toHaveValue('75');
    // …and so is a reload of the saved sheet (another device saved).
    act(() => h.socket.fire('scores_saved_notification', {}));
    await screen.findByText('Riya Mane');
    await waitFor(() => expect(time('Riya Mane')).toHaveValue('75'));

    // The other athlete is untouched by her lock.
    recordTime('p2', 84);
    await waitFor(() => expect(time('Purva Thorat')).toHaveValue('84'));
  });

  it('keeps the lock across a refresh, and unlocks on a second tap', async () => {
    await loaded();
    recordTime('p1', 70);
    await waitFor(() => expect(time('Riya Mane')).toHaveValue('70'));
    fireEvent.click(screen.getByRole('button', { name: 'Lock time for Riya Mane' }));

    // A refresh: the page goes away and comes back.
    cleanup();
    await loaded();
    expect(time('Riya Mane')).toHaveValue('70');
    expect(time('Riya Mane')).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Unlock time for Riya Mane' }));
    expect(time('Riya Mane')).toBeEnabled();
  });

  it('will not lock an empty time', async () => {
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Lock time for Purva Thorat' }));
    expect(screen.getByRole('button', { name: 'Lock time for Purva Thorat' })).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('Scorer sheet — tolerance popup', () => {
  beforeEach(() => {
    h.state.judge = { name: 'Asha Patil', ...seat('Scorer'), allAssignments: [seat('Scorer')] };
    h.state.location = { ...SESSION, isScorer: true };
    // A 4-judge panel: tolerance applies (COP §3.4 is 4- and 5-judge only).
    h.state.judges = [
      { _id: 's1', judgeType: 'Senior Judge', name: 'Ravi Gaikwad', apparatus: 'Rope Mallakhamb' },
      { _id: 's2', judgeType: 'Judge 1', name: 'Yatin Nachre', apparatus: 'Rope Mallakhamb' },
      { _id: 's3', judgeType: 'Judge 2', name: 'Swapnil Chaugole', apparatus: 'Rope Mallakhamb' },
      { _id: 's4', judgeType: 'Judge 3', name: 'Laxman Shinde', apparatus: 'Rope Mallakhamb' },
    ];
  });

  const mark = (judgeType, score) => act(() => h.socket.fire('score_updated', {
    playerId: 'p1', apparatus: 'Rope Mallakhamb', judgeType, score,
  }));

  it('pops up when the whole panel has marked and the Chief is out of tolerance', async () => {
    render(<ScorerScoring />);
    await screen.findByText('Riya Mane');

    // Evaluators 8.40 ×3 against a Chief of 9.40: gap 1.00, far over the band.
    mark('Senior Judge', 9.4);
    mark('Judge 1', 8.4);
    mark('Judge 2', 8.4);
    // Not yet: one seat has not marked.
    expect(screen.queryByText('Tolerance Limit Exceeded')).not.toBeInTheDocument();

    mark('Judge 3', 8.4);
    expect(await screen.findByText('Tolerance Limit Exceeded')).toBeInTheDocument();
    expect(screen.getByText('Tolerance hit — Riya Mane')).toBeInTheDocument();

    // Dismissed, it stays listed above the sheet and re-opens from there.
    fireEvent.click(screen.getByRole('button', { name: 'Understood — Dismiss' }));
    expect(screen.queryByText('Tolerance Limit Exceeded')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Tolerance exceeded — Riya Mane/ }));
    expect(screen.getByText('Tolerance Limit Exceeded')).toBeInTheDocument();
  });

  // Bug 2026-11-08: an unmarked seat arrives as 0 from the saved sheet, and
  // the popup counted it as a mark.
  it('stays quiet while a seat shows 0, however far the Chief is out', async () => {
    render(<ScorerScoring />);
    await screen.findByText('Riya Mane');
    mark('Senior Judge', 9.4);
    mark('Judge 1', 8.4);
    mark('Judge 2', 8.4);
    mark('Judge 3', 0);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Tolerance Limit Exceeded')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('waiting-for-marks').length).toBeGreaterThan(0);
  });

  it('stays quiet when the panel is within tolerance', async () => {
    render(<ScorerScoring />);
    await screen.findByText('Riya Mane');
    mark('Senior Judge', 8.5);
    mark('Judge 1', 8.4);
    mark('Judge 2', 8.5);
    mark('Judge 3', 8.6);
    // A longer wait: four socket marks re-render the sheet, slow under a full parallel run.
    await waitFor(() => expect(screen.getByLabelText('Riya Mane, Judge 3')).toHaveValue('8.6'), { timeout: 4000 });
    expect(screen.queryByText('Tolerance Limit Exceeded')).not.toBeInTheDocument();
  });
});

describe('Scorer sheet — Originality popup (user rule 2026-12-12)', () => {
  beforeEach(() => {
    h.state.judge = { name: 'Asha Patil', ...seat('Scorer'), allAssignments: [seat('Scorer')] };
    h.state.location = { ...SESSION, isScorer: true };
    // A 4-judge panel: tolerance applies (COP §3.4 is 4- and 5-judge only).
    h.state.judges = [
      { _id: 's1', judgeType: 'Senior Judge', name: 'Ravi Gaikwad', apparatus: 'Rope Mallakhamb' },
      { _id: 's2', judgeType: 'Judge 1', name: 'Yatin Nachre', apparatus: 'Rope Mallakhamb' },
      { _id: 's3', judgeType: 'Judge 2', name: 'Swapnil Chaugole', apparatus: 'Rope Mallakhamb' },
      { _id: 's4', judgeType: 'Judge 3', name: 'Laxman Shinde', apparatus: 'Rope Mallakhamb' },
    ];
  });

  const mark = (judgeType, score, bonus = 0) => act(() => h.socket.fire('score_updated', {
    playerId: 'p1', apparatus: 'Rope Mallakhamb', judgeType, score,
    breakdown: { difficulty: { total: 3.8 }, combination: { total: 1.6 }, execution: 0, bonus },
  }));

  it('names the athlete and every judge who gave it, before the tolerance popup', async () => {
    render(<ScorerScoring />);
    await screen.findByText('Riya Mane');
    mark('Senior Judge', 9.6, 0.2);
    expect(await screen.findByText('Originality Awarded')).toBeInTheDocument();
    expect(screen.getByText('Originality bonus — Riya Mane')).toBeInTheDocument();
    expect(screen.getByTestId('originality-award-Senior Judge')).toHaveTextContent('SR · Ravi Gaikwad: +0.20');

    // The panel then breaches tolerance: Originality stays first.
    mark('Judge 1', 8.4);
    mark('Judge 2', 8.4);
    mark('Judge 3', 8.4);
    expect(screen.queryByText('Tolerance Limit Exceeded')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Understood — Dismiss' }));
    expect(await screen.findByText('Tolerance Limit Exceeded')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Understood — Dismiss' }));

    // Its strip stays above the sheet and re-opens it.
    fireEvent.click(screen.getByRole('button', { name: /Originality considered — Riya Mane/ }));
    expect(screen.getByText('Originality Awarded')).toBeInTheDocument();
  });
});
