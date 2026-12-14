import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import InvitedCoachesPanel from './InvitedCoachesPanel';

const coaches = [
  { _id: 'c1', name: 'Ravi Kale', email: 'ravi@example.com', teams: ['Shivaji Club'] },
  { _id: 'c2', name: 'Asha Rao', email: 'asha@example.com', teams: ['Rao Akhada'] },
];
const apiWith = (data) => ({
  getInvitedCoaches: vi.fn().mockResolvedValue({ data: { data } }),
  setInvitedCoaches: vi.fn((ids) => Promise.resolve({ data: { data: { invited: ids } } })),
});

describe('InvitedCoachesPanel', () => {
  it('draws nothing for a meet that is not invite-only', async () => {
    const api = apiWith({ level: 'district', inviteOnly: false, invited: [], entered: [], coaches });
    const { container } = render(<InvitedCoachesPanel api={api} competitionId="m1" />);
    await waitFor(() => expect(api.getInvitedCoaches).toHaveBeenCalledWith('m1'));
    expect(container).toBeEmptyDOMElement();
  });

  it('invites a coach found by team name, and removes one', async () => {
    const api = apiWith({ level: 'state', inviteOnly: true, invited: ['c1'], entered: [], coaches });
    render(<InvitedCoachesPanel api={api} competitionId="m1" />);
    expect(await screen.findByText('Ravi Kale')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/Find a coach/), { target: { value: 'akhada' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invite Asha Rao' }));
    await waitFor(() => expect(api.setInvitedCoaches).toHaveBeenCalledWith(['c1', 'c2'], 'm1'));

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Ravi Kale' }));
    await waitFor(() => expect(api.setInvitedCoaches).toHaveBeenLastCalledWith(['c2'], 'm1'));
  });
});
