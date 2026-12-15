/**
 * Import teams from Excel (docs/walk-in-excel-bulk-import/PLAN.md): the
 * preview, the answers it asks for, Confirm, and the teams list.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { deskAPI } from '@/services/user/desk.api';
import DeskExcelImport, { dateWords } from './DeskExcelImport';

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/services/user/desk.api', () => ({
  deskAPI: { previewExcel: vi.fn(), startExcel: vi.fn(), excelReport: vi.fn(), getDraft: vi.fn() },
}));

const file = new File(['x'], 'teams.xlsx');
const row = (excelRow, status, extra = {}) => ({
  excelRow, number: String(excelRow - 1), firstName: 'ATHARVA', lastName: `ANGRE${excelRow}`, dateOfBirth: '2002-09-08',
  gender: 'Male', ageGroup: 'Above18', apparatus: ['Pole Mallakhamb'], status, issues: [], notes: [], matches: [], ...extra,
});
const team = (key, name, rows, extra = {}) => ({
  key, teamName: name, critical: null, notes: [], problems: [], fingerprint: `f-${key}`,
  coach: { state: 'new', name: 'Rajesh Amrale', email: key, phone: '9876543210', passwords: { coach: 'ok', player: 'ok' }, candidates: [] },
  team: { state: 'new', name }, entry: { state: 'none', needsUnlock: false },
  rows, totals: { importable: rows.filter((r) => ['new', 'check'].includes(r.status)).length, mapped: rows.filter((r) => r.status === 'mapped').length, critical: 0, expectedFee: 100 },
  ...extra,
});
const preview = {
  fingerprint: 'all', competition: { inviteOnly: true },
  totals: { teams: 2, rows: 4, mapped: 1, new: 1, registered: 0, 'other-level': 0, check: 1, critical: 1, importable: 2, expectedFee: 100 },
  teams: [
    team('rajesh@example.com', 'SGAM', [
      row(2, 'new'),
      row(3, 'check', { matches: [{ _id: 'p9', loginId: 'atharva.angre.080902', name: 'Atharva Angre', team: 'SGAM' }], dateCheck: { swapped: '2002-08-09', applied: false } }),
      row(4, 'mapped', { player: { loginId: 'om.rane.010114' }, notes: ['Sheet says apparatus Pole, Rope (entered: Pole): kept as entered.'] }),
    ]),
    team('jaya@example.com', 'JMA', [row(5, 'critical')], { critical: 'Coach Password is too weak.' }),
  ],
};

describe('DeskExcelImport', () => {
  beforeEach(() => vi.clearAllMocks());

  it('previews every team, asks only what it needs, and confirms with the fingerprint', async () => {
    deskAPI.previewExcel.mockResolvedValue({ data: { data: preview } });
    deskAPI.startExcel.mockResolvedValue({ data: { data: { teams: [{ key: 'rajesh@example.com', teamName: 'SGAM', coachName: 'Rajesh Amrale', state: 'ready', draftId: 'd1', added: 2, totals: { mapped: 1, critical: 0 } }] } } });
    deskAPI.getDraft.mockResolvedValue({ data: { data: { status: 'draft' } } });
    let bulk = { file, choices: {} };
    const onBulk = vi.fn((b) => { bulk = b; });
    const { rerender } = render(<DeskExcelImport competitionId="c1" bulk={bulk} onBulk={onBulk} onOpen={vi.fn()} onUnlock={vi.fn()} onClose={vi.fn()} />);
    await waitFor(() => expect(onBulk).toHaveBeenCalled());
    rerender(<DeskExcelImport competitionId="c1" bulk={bulk} onBulk={onBulk} onOpen={vi.fn()} onUnlock={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByText(/Nothing is saved yet/)).toBeInTheDocument();
    expect(screen.getByText(/Invite-only competition/)).toBeInTheDocument();
    expect(screen.getByText('Coach Password is too weak.')).toBeInTheDocument();
    expect(screen.getByText(/kept as entered/)).toBeInTheDocument();
    expect(screen.getAllByTestId('excel-team')).toHaveLength(2);

    // Picking the existing child re-checks the sheet with that answer.
    deskAPI.previewExcel.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Use atharva\.angre\.080902/ }));
    await waitFor(() => expect(deskAPI.previewExcel).toHaveBeenCalledWith('c1', file, { c: {}, m: { 3: 'p9' }, d: [] }));

    fireEvent.click(screen.getByRole('button', { name: /Confirm import \(1 team · 2 players\)/ }));
    await waitFor(() => expect(deskAPI.startExcel).toHaveBeenCalledWith('c1', file, expect.objectContaining({ expect: 'all' })));
  });

  it('lists the imported teams with what each needs next', async () => {
    const result = { teams: [
      { key: 'a', teamName: 'SGAM', coachName: 'Rajesh', state: 'ready', draftId: 'd1', added: 2, totals: { mapped: 0, critical: 0 } },
      { key: 'b', teamName: 'SSA', coachName: 'Sunil', state: 'unlock-needed', coach: { _id: 'k2' }, totals: { mapped: 3, critical: 0 } },
      { key: 'c', teamName: 'JMA', coachName: 'Jaya', state: 'not-imported', reason: 'Coach Password is too weak.' },
    ] };
    deskAPI.getDraft.mockResolvedValue({ data: { data: { status: 'paid' } } });
    const onUnlock = vi.fn();
    render(<DeskExcelImport competitionId="c1" bulk={{ file, choices: {}, preview, result }} onBulk={vi.fn()} onOpen={vi.fn()} onUnlock={onUnlock} onClose={vi.fn()} />);
    expect(await screen.findByText('Paid')).toBeInTheDocument();
    expect(screen.getByText('Unlock needed')).toBeInTheDocument();
    expect(screen.getByText(/Coach Password is too weak/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Unlock/ }));
    expect(onUnlock).toHaveBeenCalledWith(result.teams[1]);
  });

  it('writes dates in words', () => {
    expect(dateWords('2002-09-08')).toBe('8 Sept 2002'.replace('Sept', new Date(Date.UTC(2002, 8, 8)).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' })));
  });
});
