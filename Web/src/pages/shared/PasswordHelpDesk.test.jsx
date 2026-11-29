/**
 * The Password Help Desk tab (participation-certificates-plan.md, Part B):
 * the Gmail banner says plainly when codes are not being emailed, a valid code
 * is shown straight in the list (no reason asked), the list refreshes every
 * 15 s, and a new code / temporary password / email change go to the right
 * endpoint (the last two with a reason).
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/api', () => ({ superAdminAPI: { fix: {} } }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import PasswordHelpDesk, { GmailBanner, freesUpLine, lifeOf, REFRESH_MS, splitLine, whenLifts } from './PasswordHelpDesk';
import { showFilter } from '../superadmin/SuperAdminHistory';

const inMinutes = (m) => new Date(Date.now() + m * 60000).toISOString();

const coach = {
  _id: 'r1', kind: 'password_reset', accountType: 'coach', accountId: 'c1', name: 'Coach Alpha',
  login: 'alpha@example.com', sentTo: 'alpha@example.com', requestedAt: new Date().toISOString(),
  expiresAt: inMinutes(8), delivery: 'held_quota', source: 'self', state: 'open', code: '482913', codeHidden: null,
};
const usedPlayer = {
  ...coach, _id: 'r2', accountType: 'player', accountId: 'p1', name: 'Riya Mane', login: 'riya.mane.040512',
  delivery: 'sent', state: 'used', code: null,
};

const payload = (over = {}) => ({
  gmail: { provider: 'gmail-api', sentLast24h: 500, dailyLimit: 500, reserve: 100, exhausted: true, quotaExhaustedUntil: inMinutes(600) },
  revealLimit: { perHour: 30, left: 29 },
  requests: [coach, usedPlayer],
  ...over,
});

function makeApi(data = payload()) {
  return {
    helpdesk: {
      requests: vi.fn().mockResolvedValue({ data: { data } }),
      search: vi.fn().mockResolvedValue({ data: { data: [] } }),
      issueCode: vi.fn().mockResolvedValue({ data: { data: { code: '771204', expiresAt: inMinutes(10), login: 'riya.mane.040512', name: 'Riya Mane' } } }),
      temporaryPassword: vi.fn().mockResolvedValue({ data: { data: { temporaryPassword: 'Hk7pQ2xWmZ', login: 'alpha@example.com' } } }),
      changeEmail: vi.fn().mockResolvedValue({ data: { data: { name: 'Coach Alpha' } } }),
      updateEmailSettings: vi.fn().mockResolvedValue({ data: { data: { ...data.gmail, dailyLimit: 400, reserve: 80 } } }),
    },
  };
}

afterEach(() => { vi.useRealTimers(); });

describe('PasswordHelpDesk', () => {
  it('says Gmail is out and shows the valid code in the list, without asking for a reason', async () => {
    const api = makeApi();
    render(<PasswordHelpDesk api={api} />);
    expect(await screen.findByText('Gmail daily limit reached')).toBeInTheDocument();
    expect(screen.getByText(/500 of 500 emails sent/)).toBeInTheDocument();

    const rows = screen.getAllByTestId('helpdesk-request');
    expect(within(rows[0]).getByLabelText('Reset code for Coach Alpha')).toHaveTextContent('482913');
    expect(within(rows[0]).getByText('Not emailed: Gmail limit')).toBeInTheDocument();
    expect(within(rows[0]).getByText(/Expires in \d+ min/)).toBeInTheDocument();
    // An open code needs no "New code"; a used one offers it.
    expect(within(rows[0]).queryByRole('button', { name: /New code/ })).toBeNull();
    expect(within(rows[1]).getByText(/Used/)).toBeInTheDocument();
    expect(within(rows[1]).getByRole('button', { name: /New code/ })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Reason/)).toBeNull();
  });

  it('says Gmail is OK with the day\'s count', async () => {
    const api = makeApi(payload({ gmail: { sentLast24h: 12, dailyLimit: 500, exhausted: false, quotaExhaustedUntil: null }, requests: [] }));
    render(<PasswordHelpDesk api={api} />);
    expect(await screen.findByText('Gmail OK')).toBeInTheDocument();
    expect(screen.getByText(/12 of 500 emails sent in the last 24 h/)).toBeInTheDocument();
    expect(screen.getByText(/No one you can help asked for a code/)).toBeInTheDocument();
  });

  it('refreshes every 15 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = makeApi();
    render(<PasswordHelpDesk api={api} />);
    await waitFor(() => expect(api.helpdesk.requests).toHaveBeenCalledTimes(1));
    await act(async () => { vi.advanceTimersByTime(REFRESH_MS); });
    await waitFor(() => expect(api.helpdesk.requests).toHaveBeenCalledTimes(2));
  });

  it('makes a new code on confirm and shows it, not emailed', async () => {
    const api = makeApi();
    render(<PasswordHelpDesk api={api} />);
    const rows = await screen.findAllByTestId('helpdesk-request');
    fireEvent.click(within(rows[1]).getByRole('button', { name: /New code/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Make code' }));
    await waitFor(() => expect(api.helpdesk.issueCode).toHaveBeenCalledWith('player', 'p1'));
    expect(await screen.findByLabelText('New reset code for Riya Mane')).toHaveTextContent('771204');
  });

  it('a temporary password needs a reason and is shown once', async () => {
    const api = makeApi();
    render(<PasswordHelpDesk api={api} />);
    const rows = await screen.findAllByTestId('helpdesk-request');
    fireEvent.click(within(rows[0]).getByRole('button', { name: /Temporary password/ }));
    const confirm = await screen.findByRole('button', { name: 'Set password' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'At the desk, no email' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(api.helpdesk.temporaryPassword).toHaveBeenCalledWith('coach', 'c1', 'At the desk, no email'));
    expect(await screen.findByLabelText('Temporary password for Coach Alpha')).toHaveTextContent('Hk7pQ2xWmZ');
  });

  it('changes an email with a reason', async () => {
    const api = makeApi();
    render(<PasswordHelpDesk api={api} />);
    const rows = await screen.findAllByTestId('helpdesk-request');
    fireEvent.click(within(rows[0]).getByRole('button', { name: /Change email/ }));
    fireEvent.change(await screen.findByLabelText(/New email/), { target: { value: 'right@example.com' } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Typo in the address' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Change email' }));
    await waitFor(() => expect(api.helpdesk.changeEmail).toHaveBeenCalledWith('coach', 'c1', { email: 'right@example.com', reason: 'Typo in the address' }));
  });

  it('says so when the server has it switched off', async () => {
    const api = makeApi();
    api.helpdesk.requests.mockRejectedValue({ response: { status: 404 } });
    render(<PasswordHelpDesk api={api} />);
    expect(await screen.findByText(/switched off on this server/)).toBeInTheDocument();
  });
});

describe('helpers', () => {
  it('lifeOf reads the state in plain words', () => {
    const now = Date.now();
    expect(lifeOf({ state: 'open', expiresAt: new Date(now + 5 * 60000 - 1000).toISOString() }, now)).toBe('Expires in 5 min');
    expect(lifeOf({ state: 'superseded' }, now)).toBe('Replaced by a newer code');
  });

  it('History "Codes shown today" asks for the RESET_CODE_SHOWN records since midnight', () => {
    const now = new Date(2026, 11, 12, 15, 30);
    const filter = showFilter('codes-shown-today', now);
    expect(filter.action).toBe('RESET_CODE_SHOWN');
    expect(new Date(filter.since).getHours()).toBe(0);
    expect(showFilter('player')).toEqual({ entity: 'player' });
    expect(showFilter('')).toEqual({});
  });
});

describe('whenLifts', () => {
  it('names the day when the limit lifts tomorrow', () => {
    const now = new Date(2026, 11, 12, 15, 30);
    expect(whenLifts(new Date(2026, 11, 12, 18, 0), now)).not.toMatch(/tomorrow/);
    expect(whenLifts(new Date(2026, 11, 13, 15, 30), now)).toMatch(/^tomorrow /);
  });
});

describe('Gmail banner from the shared count', () => {
  it('shows the split by kind, the reserve and when sends free up', () => {
    render(<GmailBanner gmail={{
      sentLast24h: 312, dailyLimit: 500, reserve: 100, exhausted: false,
      byKind: { player_id: 150, password_reset: 12 }, freesUp: [{ at: inMinutes(60), count: 40 }],
    }} />);
    expect(screen.getByText(/312 of 500 emails sent in the last 24 h · 100 kept for password resets/)).toBeInTheDocument();
    expect(screen.getByTestId('gmail-split')).toHaveTextContent('By kind: Player ID 150 · password reset 12');
    expect(screen.getByText(/Frees up: \+40 at/)).toBeInTheDocument();
  });

  it('says so when the count cannot be read', () => {
    render(<GmailBanner gmail={{ sentLast24h: null, dailyLimit: 500, reserve: 100, exhausted: false, byKind: {}, freesUp: [], degraded: true }} />);
    expect(screen.getByText(/The count is not available right now/)).toBeInTheDocument();
  });

  it('line helpers', () => {
    expect(splitLine({})).toBeNull();
    expect(freesUpLine([])).toBeNull();
    expect(freesUpLine([{ at: inMinutes(1), count: 3 }])).toMatch(/^\+3 at /);
  });
});

describe('email limit form (Super Admin)', () => {
  it('is not shown to an Admin', async () => {
    render(<PasswordHelpDesk api={makeApi()} />);
    await screen.findByText('Gmail daily limit reached');
    expect(screen.queryByText(/Email limit:/)).toBeNull();
  });

  it('checks the values, asks for a reason and saves', async () => {
    const api = makeApi();
    render(<PasswordHelpDesk api={api} canEditLimit />);
    fireEvent.click(await screen.findByRole('button', { name: /Email limit: 500 a day, 100 kept back/ }));
    const form = screen.getByTestId('email-limit-form');
    const limit = within(form).getByLabelText('Daily limit');
    const reserve = within(form).getByLabelText('Kept for password resets');
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled(); // nothing changed

    fireEvent.change(reserve, { target: { value: '600' } });
    expect(within(form).getByRole('alert')).toHaveTextContent('less than the daily limit');
    fireEvent.change(limit, { target: { value: '4x00' } });
    expect(limit).toHaveValue('400');
    fireEvent.change(reserve, { target: { value: '80' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Save' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'Second Gmail account' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(api.helpdesk.updateEmailSettings).toHaveBeenCalledWith({ dailyLimit: 400, reserve: 80, reason: 'Second Gmail account' }));
    expect(await screen.findByRole('button', { name: /Email limit: 400 a day, 80 kept back/ })).toBeInTheDocument();
  });
});

