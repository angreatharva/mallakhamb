/**
 * Participation certificates on the web (docs/participation-certificates-plan.md):
 * the shared filtered list, and the Email coaches desk (the daily limit first,
 * partial sends, Continue).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-hot-toast', () => {
  const toast = vi.fn();
  toast.success = vi.fn();
  toast.error = vi.fn();
  return { default: toast };
});
vi.mock('@/services/api', () => ({ superAdminAPI: { fix: {} } }));

import CertificateList from './CertificateList';
import CertificateEmailDesk, { QuotaCard } from './CertificateEmailDesk';

afterEach(() => vi.clearAllMocks());

const item = (id, name, team, extra = {}) => ({
  id, number: `BRN26-000${id}`, status: 'issued', dryRun: false, name, team, teamId: `t-${team}`,
  gender: 'Female', ageGroup: 'Under14', ageGroupLabel: 'Under 14', apparatus: ['Rope Mallakhamb'], downloads: 0, ...extra,
});
const page = (items, over = {}) => ({
  items, total: items.length, page: 1, pageSize: 100,
  filters: {
    teams: [{ id: 't-A', name: 'DSOM-A', count: 2 }, { id: 't-B', name: 'SGAM', count: 1 }],
    genders: ['Male', 'Female'],
    ageGroups: [{ value: 'Under14', label: 'Under 14' }],
    apparatus: [{ value: 'Pole Mallakhamb', label: 'Pole' }, { value: 'Rope Mallakhamb', label: 'Rope' }],
  },
  ...over,
});

describe('CertificateList', () => {
  it('shows the certificates with their entry details and the actions', async () => {
    const load = vi.fn().mockResolvedValue(page([item(1, 'Sanvi Deshpande', 'A'), item(2, 'Isha Shah', 'B', { gender: 'Male', apparatus: ['Pole Mallakhamb', 'Hanging Mallakhamb'] })]));
    render(<CertificateList load={load} renderActions={(i) => <button type="button">Get {i.name}</button>} />);
    const cards = await screen.findAllByTestId('certificate-card');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByText('Girls')).toBeInTheDocument();
    expect(within(cards[1]).getByText('Boys')).toBeInTheDocument();
    expect(within(cards[1]).getByText('Hanging')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Get Isha Shah' })).toBeInTheDocument();
    expect(screen.getByText('2 certificates')).toBeInTheDocument();
  });

  it('sends the chosen filters to the server, and only the options that have results', async () => {
    const load = vi.fn().mockResolvedValue(page([item(1, 'Sanvi', 'A')]));
    render(<CertificateList load={load} renderActions={() => null} />);
    await screen.findAllByTestId('certificate-card');
    expect(screen.getByRole('option', { name: 'DSOM-A (2)' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Team'), { target: { value: 't-A' } });
    fireEvent.change(screen.getByLabelText('Gender'), { target: { value: 'Female' } });
    fireEvent.change(screen.getByLabelText('Apparatus'), { target: { value: 'Rope Mallakhamb' } });
    await waitFor(() => expect(load).toHaveBeenLastCalledWith({ team: 't-A', gender: 'Female', ageGroup: undefined, apparatus: 'Rope Mallakhamb', q: undefined, page: 1 }));
  });

  it('hides the team filter when there is only one team (a coach), and offers a ZIP up to 200', async () => {
    const onZip = vi.fn();
    const load = vi.fn().mockResolvedValue(page([item(1, 'Sanvi', 'A')], { filters: { ...page([]).filters, teams: [{ id: 't-A', name: 'DSOM-A', count: 1 }] } }));
    render(<CertificateList load={load} onZip={onZip} renderActions={() => null} />);
    await screen.findAllByTestId('certificate-card');
    expect(screen.queryByLabelText('Team')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Download all \(1\) as ZIP/ }));
    await waitFor(() => expect(onZip).toHaveBeenCalled());
  });

  it('says plainly when nothing has been issued yet', async () => {
    render(<CertificateList load={vi.fn().mockResolvedValue(page([]))} renderActions={() => null} />);
    expect(await screen.findByText(/They appear here as scores are published/)).toBeInTheDocument();
  });
});

const quota = (over = {}) => ({
  dailyLimit: 500, sentLast24h: 312, reserved: 0, reserve: 100, allowance: 88, exhausted: false, degraded: false,
  quotaExhaustedUntil: null, byKind: { player_id: 200, password_reset: 12 }, freesUp: [], mode: 'live', ...over,
});

describe('QuotaCard', () => {
  it('leads with what can be sent now, the used count and the reserve', () => {
    render(<QuotaCard quota={quota()} />);
    const card = screen.getByTestId('quota-card');
    expect(card).toHaveTextContent('You can send 88 certificate emails now');
    expect(card).toHaveTextContent('312 of 500');
    expect(card).toHaveTextContent('100 are kept for password resets');
    expect(card).toHaveTextContent('Player ID 200');
  });

  it('says when there is no room, and when Gmail refused', () => {
    const { rerender } = render(<QuotaCard quota={quota({ allowance: 0, sentLast24h: 420 })} />);
    expect(screen.getByTestId('quota-card')).toHaveTextContent('No room left today');
    rerender(<QuotaCard quota={quota({ allowance: 0, exhausted: true, quotaExhaustedUntil: new Date(Date.now() + 3600e3).toISOString() })} />);
    expect(screen.getByTestId('quota-card')).toHaveTextContent('Gmail limit reached');
  });
});

describe('CertificateEmailDesk', () => {
  const coaches = [
    { coachId: 'c1', coachName: 'Ajay Mane', email: 'ajay@example.com', teamId: 't1', teamName: 'DSOM-A', certificates: 10, state: 'not_emailed', newSince: 10 },
    { coachId: 'c2', coachName: 'Neha Joshi', email: 'neha@example.com', teamId: 't2', teamName: 'SGAM', certificates: 4, state: 'not_emailed', newSince: 4 },
    { coachId: 'c3', coachName: 'No Mail', email: null, teamId: 't3', teamName: 'Walk-in', certificates: 2, state: 'no_email', newSince: 2 },
  ];
  const api = (over = {}) => ({
    emailStatus: vi.fn().mockResolvedValue({ data: { data: { quota: quota({ allowance: 1 }), coaches, totals: { not_emailed: 2, no_email: 1 }, queued: 0 } } }),
    emailSend: vi.fn().mockResolvedValue({ data: { data: { queued: 2, sent: 1, failed: 0, left: 1, stoppedBy: 'daily-limit', skipped: [] } } }),
    emailContinue: vi.fn(),
    emailCancel: vi.fn(),
    emailRetry: vi.fn(),
    ...over,
  });

  it('sends only what fits now; the rest is queued', async () => {
    const a = api();
    render(<CertificateEmailDesk api={a} competitionId="m1" />);
    fireEvent.click(await screen.findByRole('button', { name: /Select all 2/ }));
    fireEvent.click(screen.getByRole('button', { name: /Send to 2 coaches/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('1 can go now');
    expect(within(dialog).getByLabelText('How many to send now')).toHaveValue('1');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send 1 now' }));
    await waitFor(() => expect(a.emailSend).toHaveBeenCalledWith('m1', { coachIds: ['c1', 'c2'], sendNow: 1, autoContinue: false }));
  });

  it('a coach without an email cannot be selected', async () => {
    render(<CertificateEmailDesk api={api()} competitionId="m1" />);
    await screen.findByTestId('coach-rows');
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    expect(screen.getByLabelText('Select No Mail')).toBeDisabled();
  });

  it('offers Continue for queued emails, up to what fits', async () => {
    const a = api({
      emailStatus: vi.fn().mockResolvedValue({ data: { data: { quota: quota({ allowance: 5 }), coaches, totals: {}, queued: 3 } } }),
      emailContinue: vi.fn().mockResolvedValue({ data: { data: { sent: 3, failed: 0, left: 0 } } }),
    });
    render(<CertificateEmailDesk api={a} competitionId="m1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue (3)' }));
    await waitFor(() => expect(a.emailContinue).toHaveBeenCalledWith('m1', { sendNow: 3 }));
  });
});
