import { useCallback, useEffect, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import { UserPlus, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { Button, Heading } from '@/components/ui';
import { DarkCard, DarkSearch } from '@/components/admin/AdminKit';
import { levelLabel } from '@/utils/competition/levels';

const SHOWN = 8;

/**
 * Invited coaches of one meet (user rule 2026-12-14). State, National and
 * International meets are invite-only: a coach sees and enters one only when
 * listed here, or when their team is already entered. Draws nothing for a meet
 * of any other level. Each Invite / Remove saves at once.
 *
 * @param {{api: {getInvitedCoaches: Function, setInvitedCoaches: Function}, competitionId: string}} props
 */
const InvitedCoachesPanel = ({ api, competitionId }) => {
  const [data, setData] = useState(null);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    api.getInvitedCoaches(competitionId)
      .then((res) => setData(res.data.data))
      .catch(() => setData(null));
  }, [api, competitionId]);
  useEffect(() => { setData(null); setSearch(''); load(); }, [load]);

  const byId = useMemo(() => new Map((data?.coaches || []).map((c) => [c._id, c])), [data]);
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q.length < 2 || !data) return [];
    const invited = new Set(data.invited);
    return data.coaches
      .filter((c) => !invited.has(c._id) && `${c.name} ${c.email} ${c.teams.join(' ')}`.toLowerCase().includes(q))
      .slice(0, SHOWN);
  }, [data, search]);

  if (!data?.inviteOnly) return null;

  const save = async (invited) => {
    setSaving(true);
    try {
      const res = await api.setInvitedCoaches(invited, competitionId);
      setData((d) => ({ ...d, invited: res.data.data.invited }));
    } catch (e) {
      toast.error(e?.response?.data?.message || 'Could not save the invited coaches');
      load();
    } finally {
      setSaving(false);
    }
  };

  const line = (c) => [c.email, c.teams.join(', ')].filter(Boolean).join(' · ');

  return (
    <DarkCard className="p-6">
      <p className="type-tag mt-0 mb-2 text-accent-fg">{levelLabel(data.level)} meet · by invitation</p>
      <Heading level={2} step="display-s" className="mb-2">Invited coaches</Heading>
      <p className="type-body-s text-fg-muted mt-0 mb-4">
        Only these coaches, and coaches whose team is already entered ({data.entered.length}), can see and enter this meet.
      </p>

      {data.invited.length === 0 ? (
        <p className="type-body-s text-fg-muted mb-4">Nobody invited yet.</p>
      ) : (
        <ul className="grid gap-2 mb-4 p-0 list-none">
          {data.invited.map((id) => {
            const c = byId.get(id) || { _id: id, name: 'Coach', email: '', teams: [] };
            return (
              <li key={id} className="flex items-center justify-between gap-3 rounded-xl border border-line px-4 py-2">
                <span className="min-w-0">
                  <span className="block font-semibold text-ink truncate">{c.name}</span>
                  <span className="block text-xs text-fg-muted truncate">{line(c)}</span>
                </span>
                <Button variant="ghost" size="sm" icon={X} disabled={saving}
                  onClick={() => save(data.invited.filter((x) => x !== id))} aria-label={`Remove ${c.name}`}>
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <DarkSearch value={search} onChange={setSearch} placeholder="Find a coach by name, email or team…" />
      {matches.length > 0 && (
        <ul className="grid gap-2 mt-3 p-0 list-none">
          {matches.map((c) => (
            <li key={c._id} className="flex items-center justify-between gap-3 rounded-xl border border-line px-4 py-2">
              <span className="min-w-0">
                <span className="block font-semibold text-ink truncate">{c.name}</span>
                <span className="block text-xs text-fg-muted truncate">{line(c)}</span>
              </span>
              <Button variant="line" size="sm" icon={UserPlus} disabled={saving}
                onClick={() => save([...data.invited, c._id])} aria-label={`Invite ${c.name}`}>
                Invite
              </Button>
            </li>
          ))}
        </ul>
      )}
      {search.trim().length >= 2 && matches.length === 0 && (
        <p className="type-body-s text-fg-muted mt-3 mb-0">No other coach matches.</p>
      )}
    </DarkCard>
  );
};

InvitedCoachesPanel.propTypes = {
  api: PropTypes.shape({ getInvitedCoaches: PropTypes.func.isRequired, setInvitedCoaches: PropTypes.func.isRequired }).isRequired,
  competitionId: PropTypes.string.isRequired,
};

export default InvitedCoachesPanel;
