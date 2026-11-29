import { useCallback, useEffect, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import toast from 'react-hot-toast';
import { Mail, PlayCircle, RefreshCw, RotateCcw, XCircle } from 'lucide-react';
import {
  Button, ConfirmDialog, Dialog, EmptyState, Field, Input, Notice, Panel, Segmented, Spinner, StatusTag,
} from '@/components/ui';
import { KIND_LABEL, whenLifts } from '@/pages/shared/PasswordHelpDesk';

/**
 * The Email coaches desk (docs/participation-certificates-plan.md §2A.5).
 *
 * The admin decides: the Gmail account's daily limit is shown first (shared by
 * every email the site sends, with a reserve kept for password resets), then
 * the coaches with certificates. Send what fits now; the rest stays queued and
 * "Continue" sends the next slice — today when room frees up, or tomorrow.
 * "Continue automatically" (per send, off by default) lets the server drain
 * the queue each morning instead.
 */

const STATE = {
  not_emailed: ['info', 'Not emailed'],
  emailed: ['success', 'Emailed'],
  new_since: ['warning', 'New since last email'],
  queued: ['info', 'Queued'],
  failed: ['danger', 'Failed'],
  uncertain: ['warning', 'Unsure if sent'],
  no_email: ['info', 'No email address'],
};
const FILTERS = [
  { value: 'not_emailed', label: 'Not emailed' },
  { value: 'new_since', label: 'New since email' },
  { value: 'queued', label: 'Queued' },
  { value: 'problems', label: 'Failed' },
  { value: 'all', label: 'All' },
];
const when = (d) => (d ? new Date(d).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

export function QuotaCard({ quota }) {
  if (!quota) return null;
  const used = quota.sentLast24h;
  const split = Object.entries(quota.byKind || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${KIND_LABEL[k] || k} ${n}`).join(' · ');
  // "+40 at 18:10" or "+545 tomorrow 15:58": the window is a rolling 24 h.
  const frees = (quota.freesUp || []).slice(0, 3).map((f) => {
    const when = whenLifts(f.at);
    return `+${f.count} ${/^\d/.test(when) && when.length <= 8 ? `at ${when}` : when}`;
  }).join(', ') || null;
  const tone = quota.exhausted ? 'danger' : quota.allowance > 0 ? 'success' : 'warning';
  const title = quota.exhausted
    ? `Gmail limit reached until about ${whenLifts(quota.quotaExhaustedUntil)}`
    : quota.allowance > 0 ? `You can send ${quota.allowance} certificate email${quota.allowance === 1 ? '' : 's'} now` : 'No room left today for certificate emails';
  return (
    <Notice tone={tone} title={title} data-testid="quota-card">
      <div className="grid gap-1">
        <p className="m-0">
          {used === null || used === undefined ? 'The email count is not available right now, so sending is paused.' : (
            <>Gmail: <strong>{used} of {quota.dailyLimit}</strong> used in the last 24 h{quota.reserved ? ` (+${quota.reserved} being sent)` : ''}. <strong>{quota.reserve}</strong> are kept for password resets and other mail.</>
          )}
        </p>
        {split && <p className="m-0 type-caption">By kind: {split}</p>}
        {frees && <p className="m-0 type-caption">Frees up: {frees}</p>}
        {quota.mode === 'dry-run' && <p className="m-0 type-caption"><strong>Dry run:</strong> emails go to the test address, not to coaches.</p>}
      </div>
    </Notice>
  );
}
QuotaCard.propTypes = { quota: PropTypes.object };

export default function CertificateEmailDesk({ api, competitionId }) {
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('not_emailed');
  const [picked, setPicked] = useState(new Set());
  const [sendOpen, setSendOpen] = useState(false);
  const [sendNow, setSendNow] = useState('');
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      setData((await api.emailStatus(competitionId)).data.data);
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not load the email desk');
    }
  }, [api, competitionId]);
  useEffect(() => { setData(null); setPicked(new Set()); load(); }, [load]);

  const rows = useMemo(() => (data?.coaches || []).filter((c) => {
    if (filter === 'all') return true;
    if (filter === 'problems') return c.state === 'failed' || c.state === 'uncertain';
    return c.state === filter;
  }), [data, filter]);
  const selectable = (c) => !!c.email && c.state !== 'queued';
  const selectedRows = (data?.coaches || []).filter((c) => picked.has(c.coachId));
  const allowance = data?.quota?.allowance || 0;
  const queued = data?.queued || 0;

  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const selectAll = () => setPicked(new Set(rows.filter(selectable).map((c) => c.coachId)));

  const openSend = () => {
    setSendNow(String(Math.min(selectedRows.length, allowance)));
    setAuto(false);
    setSendOpen(true);
  };

  const report = (r) => {
    const parts = [];
    if (r.sent) parts.push(`${r.sent} sent`);
    if (r.failed) parts.push(`${r.failed} failed`);
    if (r.left) parts.push(`${r.left} still queued`);
    if (r.skipped?.length) parts.push(`${r.skipped.length} skipped`);
    const why = { 'daily-limit': 'Daily limit reached.', 'gmail-limit': 'Gmail refused: limit reached.' }[r.stoppedBy] || '';
    toast(parts.length ? `${parts.join(', ')}. ${why}`.trim() : why || 'Nothing to send', { duration: 6000 });
  };

  const send = async () => {
    setBusy(true);
    try {
      const n = sendNow === '' ? 0 : Number(sendNow);
      const res = await api.emailSend(competitionId, { coachIds: [...picked], sendNow: n, autoContinue: auto });
      report(res.data.data);
      setSendOpen(false);
      setPicked(new Set());
      await load();
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not send');
    } finally {
      setBusy(false);
    }
  };

  const cont = async () => {
    setBusy(true);
    try {
      const res = await api.emailContinue(competitionId, { sendNow: Math.min(queued, allowance) });
      report(res.data.data);
      await load();
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not continue');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    try {
      const res = await api.emailCancel(competitionId, {});
      toast.success(`${res.data.data.cancelled} removed from the queue`);
      setCancelOpen(false);
      load();
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not cancel');
    }
  };

  const retry = async () => {
    try {
      const res = await api.emailRetry(competitionId);
      toast.success(`${res.data.data.requeued} put back in the queue`);
      load();
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not retry');
    }
  };

  if (!data) return <Spinner label="Loading the email desk" />;
  const t = data.totals || {};
  const n = Number(sendNow || 0);

  return (
    <div className="grid gap-4" data-testid="email-desk">
      <QuotaCard quota={data.quota} />

      {queued > 0 && (
        <Panel className="flex flex-wrap items-center gap-3">
          <p className="m-0 type-body flex-1 min-w-56"><strong>{queued}</strong> coach email{queued === 1 ? '' : 's'} queued{allowance ? `; up to ${Math.min(queued, allowance)} can go now.` : '. No room today; continue when the limit frees up.'}</p>
          <Button icon={PlayCircle} loading={busy} disabled={!allowance} onClick={cont}>Continue ({Math.min(queued, allowance)})</Button>
          <Button variant="ghost" icon={XCircle} onClick={() => setCancelOpen(true)}>Cancel queued</Button>
        </Panel>
      )}

      <Panel className="grid gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented label="Show" options={FILTERS} value={filter} onChange={(v) => { setFilter(v); setPicked(new Set()); }} />
          <Button variant="ghost" size="sm" icon={RefreshCw} onClick={load}>Refresh</Button>
          {(t.failed || t.uncertain) ? <Button variant="ghost" size="sm" icon={RotateCcw} onClick={retry}>Retry failed</Button> : null}
        </div>
        <p className="type-caption text-fg-muted m-0">
          {data.coaches.length} coach(es) with certificates · not emailed {t.not_emailed || 0} · emailed {t.emailed || 0} · new since {t.new_since || 0} · queued {t.queued || 0} · failed {(t.failed || 0) + (t.uncertain || 0)} · no email {t.no_email || 0}
        </p>
        {rows.length === 0 ? (
          <EmptyState tag="Nobody here">{data.coaches.length ? 'No coach matches this view.' : 'No certificates have been issued yet.'}</EmptyState>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="line" size="sm" onClick={selectAll}>Select all {rows.filter(selectable).length}</Button>
              {picked.size > 0 && <Button variant="ghost" size="sm" onClick={() => setPicked(new Set())}>Clear selection</Button>}
              <Button icon={Mail} disabled={!picked.size} onClick={openSend}>Send to {picked.size} coach{picked.size === 1 ? '' : 'es'}…</Button>
            </div>
            <ul className="grid gap-2 list-none m-0 p-0" data-testid="coach-rows">
              {rows.map((c) => {
                const [tone, label] = STATE[c.state] || ['info', c.state];
                return (
                  <li key={c.coachId} className="ui-panel p-3 grid grid-cols-[auto_1fr] gap-3 items-start">
                    <input
                      type="checkbox"
                      className="mt-1 w-5 h-5"
                      aria-label={`Select ${c.coachName}`}
                      disabled={!selectable(c)}
                      checked={picked.has(c.coachId)}
                      onChange={() => toggle(c.coachId)}
                    />
                    <div className="min-w-0 grid gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="type-body font-semibold">{c.teamName}</span>
                        <StatusTag status={tone}>{label}</StatusTag>
                      </div>
                      <span className="type-caption text-fg-muted break-all">
                        {c.coachName}{c.email ? ` · ${c.email}` : ''} · {c.certificates} certificate{c.certificates === 1 ? '' : 's'}
                        {c.lastSentAt ? ` · last emailed ${when(c.lastSentAt)} (${c.lastIncluded})` : ''}
                        {c.state === 'new_since' ? ` · +${c.newSince} new` : ''}
                        {c.queuedAt ? ` · queued ${when(c.queuedAt)}${c.carriedOver ? ' (carried over)' : ''}${c.autoContinue ? ' · continues automatically' : ''}` : ''}
                      </span>
                      {c.lastError && <span className="type-caption text-danger-fg">{c.lastError}</span>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Panel>

      <Dialog
        open={sendOpen}
        onClose={() => !busy && setSendOpen(false)}
        title={`Email ${selectedRows.length} coach${selectedRows.length === 1 ? '' : 'es'}`}
        actions={(
          <>
            <Button variant="line" onClick={() => setSendOpen(false)} disabled={busy}>Cancel</Button>
            <Button icon={Mail} loading={busy} onClick={send}>{n > 0 ? `Send ${n} now` : 'Queue only'}</Button>
          </>
        )}
      >
        <div className="grid gap-3">
          <p className="m-0">
            <strong>{Math.min(selectedRows.length, allowance)}</strong> can go now within today&apos;s limit.
            {selectedRows.length > allowance ? <> The other <strong>{selectedRows.length - Math.min(selectedRows.length, n)}</strong> stay queued, and you can continue later or tomorrow.</> : null}
          </p>
          <Field label="Send now" help={`0 to ${Math.min(selectedRows.length, allowance)}. Keep some room if the desk needs email today.`}>
            <Input
              numeric
              value={sendNow}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, '');
                setSendNow(v === '' ? '' : String(Math.min(Number(v), Math.min(selectedRows.length, allowance))));
              }}
              aria-label="How many to send now"
            />
          </Field>
          <label className="flex items-start gap-2 type-body-s">
            <input type="checkbox" className="mt-1 w-5 h-5" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            <span>Continue automatically: send the rest each morning, as the limit allows (still keeping the reserve).</span>
          </label>
          <p className="m-0 type-caption text-fg-muted">
            Each coach gets one short email with a link to their team&apos;s certificates. No attachments.
          </p>
        </div>
      </Dialog>

      <ConfirmDialog open={cancelOpen} onClose={() => setCancelOpen(false)} onConfirm={cancel} title="Cancel the queued emails?" confirmText="Cancel queued" tone="danger">
        The {queued} queued email{queued === 1 ? '' : 's'} will not be sent. You can select those coaches again later.
      </ConfirmDialog>
    </div>
  );
}

CertificateEmailDesk.propTypes = { api: PropTypes.object.isRequired, competitionId: PropTypes.string.isRequired };
