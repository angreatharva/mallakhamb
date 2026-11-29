import { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import toast from 'react-hot-toast';
import { KeyRound, Mail, RefreshCw, Search, Settings2, TicketCheck } from 'lucide-react';
import {
  Button, ConfirmDialog, EmptyState, Field, Heading, Input, Notice, Panel, Select, Spinner, StatusTag, Tag,
} from '@/components/ui';
import { ReasonDialog, errorOf } from '../superadmin/SuperAdminHistory';

/**
 * Password Help Desk (docs/participation-certificates-plan.md, Part B): the
 * Super Admin and Admin dashboards' "Help Desk" tab, used at a venue desk —
 * on a phone as often as a laptop.
 *
 * When Gmail's daily limit runs out, reset codes stop arriving. This shows
 * the codes people asked for in the last 24 hours (refreshed every 15 s), so
 * the desk reads one out and the person types it on the normal Forgot-password
 * screen. A new code, a temporary password or a corrected email are one tap
 * away. WHO may be helped is decided by the server: an Admin only sees the
 * accounts of the meets they run. Every code shown is recorded in History.
 */

const ID = 'helpdesk';
export const REFRESH_MS = 15000;
const TYPE_LABEL = { player: 'Player', coach: 'Coach', judge: 'Judge', admin: 'Admin' };

/** How the email attempt ended, in plain words. */
export const DELIVERY = {
  sent: ['success', 'Emailed'],
  pending: ['info', 'Sending…'],
  failed: ['danger', 'Email failed'],
  held_quota: ['warning', 'Not emailed: Gmail limit'],
  no_email: ['info', 'No email address'],
  desk: ['info', 'Made at the desk'],
};

const STATE = { used: 'Used', expired: 'Expired', superseded: 'Replaced by a newer code', too_many_guesses: 'Too many wrong tries', cancelled: 'Cancelled' };

const clock = (value) => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** "13:30", or "tomorrow 13:30" — Gmail's limit usually lifts the next day. */
export function whenLifts(value, now = new Date()) {
  const at = new Date(value);
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return clock(at);
  if (days === 1) return `tomorrow ${clock(at)}`;
  return `${at.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${clock(at)}`;
}

/** "expires in 7 min" while open, else what closed it. */
export function lifeOf(request, now = Date.now()) {
  if (request.state !== 'open') return STATE[request.state] || 'Closed';
  const minutes = Math.ceil((new Date(request.expiresAt).getTime() - now) / 60000);
  return minutes <= 0 ? 'Expired' : `Expires in ${minutes} min`;
}

/** What each kind of email is called on the banner. */
export const KIND_LABEL = {
  password_reset: 'password reset',
  password_changed: 'password changed',
  email_change: 'email change',
  player_id: 'Player ID',
  level_team: 'level team',
  qualifiers: 'qualifiers',
  certificates: 'certificates',
  other: 'other',
};

/** "312 of 500 emails sent in the last 24 h", or why the count is missing. */
export function countLine(gmail) {
  if (!gmail?.dailyLimit) return null;
  if (gmail.sentLast24h === null || gmail.sentLast24h === undefined) return `Limit ${gmail.dailyLimit} a day. The count is not available right now.`;
  return `${gmail.sentLast24h} of ${gmail.dailyLimit} emails sent in the last 24 h`;
}

/** "password reset 12 · Player ID 40" — biggest first. */
export function splitLine(byKind = {}) {
  const parts = Object.entries(byKind).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  return parts.length ? parts.map(([k, n]) => `${KIND_LABEL[k] || k} ${n}`).join(' · ') : null;
}

/** "+40 at 18:10, +120 at 21:00" — when the oldest sends leave the window. */
export function freesUpLine(freesUp = [], max = 3) {
  return freesUp.length ? freesUp.slice(0, max).map((f) => `+${f.count} at ${clock(f.at)}`).join(', ') : null;
}

/** The Gmail banner: OK with today's count, or the limit and when it lifts. */
export const GmailBanner = ({ gmail }) => {
  if (!gmail) return null;
  const count = countLine(gmail);
  const split = splitLine(gmail.byKind);
  const frees = gmail.exhausted ? null : freesUpLine(gmail.freesUp);
  const details = (
    <>
      {count && <p className="m-0 type-caption">{count}{gmail.reserve ? ` · ${gmail.reserve} kept for password resets and other mail` : ''}</p>}
      {split && <p className="m-0 type-caption" data-testid="gmail-split">By kind: {split}</p>}
      {frees && <p className="m-0 type-caption">Frees up: {frees}</p>}
    </>
  );
  if (gmail.exhausted) {
    return (
      <Notice tone="danger" title="Gmail daily limit reached" data-testid="gmail-banner">
        <div className="grid gap-1">
          <p className="m-0">
            Codes are not being emailed until about <strong>{whenLifts(gmail.quotaExhaustedUntil)}</strong>. Read them out from the list below.
          </p>
          {details}
        </div>
      </Notice>
    );
  }
  return (
    <Notice tone="success" title="Gmail OK" data-testid="gmail-banner">
      <div className="grid gap-1">
        <p className="m-0">Codes are being emailed.</p>
        {details}
      </div>
    </Notice>
  );
};
GmailBanner.propTypes = { gmail: PropTypes.object };

/**
 * Super Admin only: the Gmail account's daily limit and the reserve kept for
 * password resets and other mail. Saved with a reason, recorded in History.
 */
export const EmailLimitForm = ({ gmail, onSave }) => {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState('');
  const [reserve, setReserve] = useState('');
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!open && gmail?.dailyLimit) {
      setLimit(String(gmail.dailyLimit));
      setReserve(String(gmail.reserve ?? 0));
    }
  }, [gmail?.dailyLimit, gmail?.reserve, open]);

  const digits = (setter) => (e) => setter(e.target.value.replace(/\D/g, '').slice(0, 6));
  const l = Number(limit);
  const r = Number(reserve);
  const error = !limit || l < 1 ? 'The daily limit must be at least 1.'
    : reserve === '' ? 'Enter a reserve (0 or more).'
      : r >= l ? 'The reserve must be less than the daily limit.' : null;
  const changed = gmail && (l !== gmail.dailyLimit || r !== gmail.reserve);

  if (!open) {
    return (
      <Button size="sm" variant="ghost" className="justify-self-start" icon={Settings2} onClick={() => setOpen(true)}>
        Email limit: {gmail?.dailyLimit ?? '—'} a day, {gmail?.reserve ?? '—'} kept back
      </Button>
    );
  }
  return (
    <Panel className="grid gap-3 p-4" data-testid="email-limit-form">
      <Heading level={3} step="display-s">Email limit</Heading>
      <p className="m-0 type-body-s text-fg-muted">
        What the Gmail account may send in 24 hours, and how many of those are kept for password resets and other mail.
        Bulk email (certificates) only uses the rest.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id={`${ID}-limit`} label="Daily limit">
          <Input inputMode="numeric" autoComplete="off" value={limit} onChange={digits(setLimit)} />
        </Field>
        <Field id={`${ID}-reserve`} label="Kept for password resets">
          <Input inputMode="numeric" autoComplete="off" value={reserve} onChange={digits(setReserve)} />
        </Field>
      </div>
      {error && <p role="alert" className="m-0 ui-field__error type-caption">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!!error || !changed} onClick={() => setConfirming(true)}>Save</Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
      <ReasonDialog
        open={confirming}
        title="Change the email limit?"
        confirmText="Save"
        onClose={() => setConfirming(false)}
        onConfirm={async (reason) => {
          const ok = await onSave({ dailyLimit: l, reserve: r, reason });
          if (ok) { setConfirming(false); setOpen(false); }
        }}
      >
        <p className="type-body-s m-0">Daily limit <strong>{l}</strong>, kept for password resets <strong>{r}</strong>.</p>
      </ReasonDialog>
    </Panel>
  );
};
EmailLimitForm.propTypes = { gmail: PropTypes.object, onSave: PropTypes.func.isRequired };

/** A code, large enough to read out across a desk. */
const Code = ({ value, label = 'Reset code' }) => (
  <output aria-label={label} className="type-num-m tracking-widest text-fg select-all" data-testid="helpdesk-code">{value}</output>
);
Code.propTypes = { value: PropTypes.string.isRequired, label: PropTypes.string };

/** The three things the desk can do for one account. */
const Actions = ({ account, canIssue = true, onAction }) => (
  <div className="flex flex-wrap gap-2">
    {canIssue && <Button size="sm" variant="line" icon={TicketCheck} onClick={() => onAction('code', account)}>New code</Button>}
    <Button size="sm" variant="line" icon={KeyRound} onClick={() => onAction('password', account)}>Temporary password</Button>
    {account.type !== 'admin' && <Button size="sm" variant="line" icon={Mail} onClick={() => onAction('email', account)}>Change email</Button>}
  </div>
);
Actions.propTypes = { account: PropTypes.object.isRequired, canIssue: PropTypes.bool, onAction: PropTypes.func.isRequired };

const RequestRow = ({ request, onAction }) => {
  const [tone, label] = DELIVERY[request.delivery] || ['info', request.delivery];
  const account = { type: request.accountType, _id: request.accountId, name: request.name, login: request.login };
  const isReset = request.kind === 'password_reset';
  return (
    <li>
      <Panel className="grid gap-3 p-4" data-testid="helpdesk-request">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="grid gap-1 min-w-0">
            <span className="flex flex-wrap items-center gap-2">
              <strong className="type-body">{request.name}</strong>
              <Tag>{TYPE_LABEL[request.accountType] || request.accountType}</Tag>
              {!isReset && <Tag tone="accent">Email change</Tag>}
            </span>
            {request.login && <code className="type-caption break-all">{request.login}</code>}
          </div>
          <StatusTag status={tone}>{label}</StatusTag>
        </div>
        <p className="m-0 type-caption text-fg-muted">
          Asked at {clock(request.requestedAt)} · {lifeOf(request)}
          {request.sentTo && request.delivery !== 'no_email' ? ` · to ${request.sentTo}` : ''}
        </p>
        {request.code && (
          <div className="grid gap-1">
            <Code value={request.code} label={isReset ? `Reset code for ${request.name}` : `Email-change code for ${request.name}`} />
            <span className="type-caption text-fg-muted">
              {isReset ? 'They type it on the Forgot password screen.' : 'They type it on their profile to confirm the new email.'}
            </span>
          </div>
        )}
        {request.codeHidden === 'limit' && (
          <p className="m-0 type-caption text-fg-muted">You have been shown 30 codes this hour. Make a new code instead, or wait.</p>
        )}
        <Actions account={account} canIssue={isReset && !request.code} onAction={onAction} />
      </Panel>
    </li>
  );
};
RequestRow.propTypes = { request: PropTypes.object.isRequired, onAction: PropTypes.func.isRequired };

/** Find any account in scope to help them without a request. */
const AccountSearch = ({ api, onAction }) => {
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const search = async (event) => {
    event.preventDefault();
    if (q.trim().length < 2) return;
    setBusy(true);
    try {
      const res = await api.helpdesk.search(q.trim());
      setResults(res.data?.data || []);
    } catch (error) {
      toast.error(errorOf(error, 'Search failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel className="grid gap-3 p-4">
      <Heading level={3} step="display-s">Find an account</Heading>
      <form className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end" onSubmit={search}>
        <Field id={`${ID}-q`} label="Name, email or Player ID">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. riya, coach@club.in" autoComplete="off" />
        </Field>
        <Button type="submit" icon={Search} variant="line" loading={busy} disabled={q.trim().length < 2}>Search</Button>
      </form>
      {results && (results.length === 0
        ? <p className="m-0 type-body-s text-fg-muted">No account you can help matches.</p>
        : (
          <ul className="m-0 p-0 list-none grid gap-3" data-testid="helpdesk-results">
            {results.map((a) => (
              <li key={`${a.type}-${a._id}`} className="grid gap-2 py-2 border-b border-line">
                <span className="flex flex-wrap items-center gap-2">
                  <strong className="type-body-s">{a.name}</strong>
                  <Tag>{TYPE_LABEL[a.type]}</Tag>
                  {!a.isActive && <StatusTag status="danger">Deactivated</StatusTag>}
                </span>
                {a.login && <code className="type-caption break-all">{a.login}</code>}
                <Actions account={a} onAction={onAction} />
              </li>
            ))}
          </ul>
        ))}
    </Panel>
  );
};
AccountSearch.propTypes = { api: PropTypes.object.isRequired, onAction: PropTypes.func.isRequired };

const PasswordHelpDesk = ({ api, canEditLimit = false }) => {
  const [data, setData] = useState(null);
  const [off, setOff] = useState(false);
  const [error, setError] = useState(null);
  const [action, setAction] = useState(null); // { kind, account }
  const [result, setResult] = useState(null);
  const [email, setEmail] = useState('');
  const [emailType, setEmailType] = useState('self');
  const live = useRef(true);

  const load = useCallback(async () => {
    try {
      const res = await api.helpdesk.requests();
      if (!live.current) return;
      setData(res.data?.data || null);
      setError(null);
    } catch (err) {
      if (!live.current) return;
      if (err?.response?.status === 404) setOff(true);
      else setError(errorOf(err, 'Could not load the Help Desk'));
    }
  }, [api]);

  useEffect(() => {
    live.current = true;
    load();
    // Every 15 s while the tab is on screen; at once when it comes back.
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const onAction = (kind, account) => {
    setAction({ kind, account });
    if (kind === 'email') { setEmail(''); setEmailType('self'); }
  };
  const close = () => setAction(null);
  const who = action?.account;

  const issueCode = async () => {
    try {
      const res = await api.helpdesk.issueCode(who.type, who._id);
      setResult({ kind: 'code', ...res.data?.data });
      load();
    } catch (err) {
      throw new Error(errorOf(err, 'Could not make a new code'));
    }
  };
  const setPassword = async (reason) => {
    try {
      const res = await api.helpdesk.temporaryPassword(who.type, who._id, reason);
      setResult({ kind: 'password', name: who.name, ...res.data?.data });
      close();
    } catch (err) {
      toast.error(errorOf(err, 'Could not set a temporary password'));
    }
  };
  const changeEmail = async (reason) => {
    try {
      const res = await api.helpdesk.changeEmail(who.type, who._id, {
        email: email.trim(), reason, ...(who.type === 'player' ? { emailType } : {}),
      });
      toast.success(`${res.data?.data?.name || who.name}: email changed, signed out everywhere`);
      close();
      load();
    } catch (err) {
      toast.error(errorOf(err, 'Could not change the email'));
    }
  };

  const saveLimit = async (values) => {
    try {
      const res = await api.helpdesk.updateEmailSettings(values);
      setData((d) => (d ? { ...d, gmail: res.data?.data || d.gmail } : d));
      toast.success('Email limit saved');
      return true;
    } catch (err) {
      toast.error(errorOf(err, 'Could not save the email limit'));
      return false;
    }
  };

  if (off) {
    return <EmptyState tag="Switched off">The Password Help Desk is switched off on this server.</EmptyState>;
  }

  const requests = data?.requests || [];
  return (
    <div className="grid gap-4" data-testid="password-helpdesk">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="grid gap-1">
          <Heading level={2} step="display-m">Password Help Desk</Heading>
          <p className="type-body-s text-fg-muted m-0">
            Reset codes asked for in the last 24 hours. Read the code out; they type it on the normal Forgot password screen.
          </p>
        </div>
        <Button size="sm" variant="ghost" icon={RefreshCw} onClick={load}>Refresh</Button>
      </div>

      {error && <Notice tone="danger" title="Could not load">{error}</Notice>}
      <GmailBanner gmail={data?.gmail} />
      {canEditLimit && data?.gmail && <EmailLimitForm gmail={data.gmail} onSave={saveLimit} />}

      {result?.kind === 'code' && (
        <Notice tone="warning" title={`New code for ${result.name}`}>
          <div className="grid gap-1">
            <Code value={result.code} label={`New reset code for ${result.name}`} />
            <p className="m-0 type-caption">
              Not emailed. Sign-in: <code className="break-all">{result.login || '—'}</code> · valid until {clock(result.expiresAt)}. They enter it on the Forgot password screen.
            </p>
            <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setResult(null)}>Done</Button>
          </div>
        </Notice>
      )}
      {result?.kind === 'password' && (
        <Notice tone="warning" title={`Temporary password for ${result.name} — shown once`}>
          <div className="grid gap-1">
            <Code value={result.temporaryPassword} label={`Temporary password for ${result.name}`} />
            <p className="m-0 type-caption">
              Sign-in: <code className="break-all">{result.login || '—'}</code>. They were signed out everywhere and change it from their profile.
            </p>
            <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setResult(null)}>Done</Button>
          </div>
        </Notice>
      )}

      <section className="grid gap-3" aria-labelledby={`${ID}-requests`}>
        <Heading level={3} step="display-s" id={`${ID}-requests`}>Requests</Heading>
        {data === null && !error ? <div className="py-8 flex justify-center"><Spinner label="Loading requests" /></div>
          : requests.length === 0 ? <EmptyState tag="Nothing yet">No one you can help asked for a code in the last 24 hours.</EmptyState>
            : (
              <ul className="m-0 p-0 list-none grid gap-3" data-testid="helpdesk-requests">
                {requests.map((r) => <RequestRow key={r._id} request={r} onAction={onAction} />)}
              </ul>
            )}
      </section>

      <AccountSearch api={api} onAction={onAction} />

      <ConfirmDialog
        open={action?.kind === 'code'}
        onClose={close}
        onConfirm={issueCode}
        title={who ? `New code for ${who.name}?` : ''}
        confirmText="Make code"
      >
        <p className="type-body-s m-0">The code is shown here and not emailed. Any older code stops working.</p>
      </ConfirmDialog>

      <ReasonDialog
        open={action?.kind === 'password'}
        title={who ? `Temporary password for ${who.name}?` : ''}
        confirmText="Set password"
        onClose={close}
        onConfirm={setPassword}
      >
        <p className="type-body-s m-0">A temporary password is shown to you once. They are signed out on every device.</p>
      </ReasonDialog>

      <ReasonDialog
        open={action?.kind === 'email'}
        title={who ? `Change ${who.name}'s email?` : ''}
        confirmText="Change email"
        onClose={close}
        onConfirm={changeEmail}
      >
        <p className="type-body-s m-0">They are signed out on every device, and the old address is told.</p>
        <Field id={`${ID}-email`} label="New email" required>
          <Input type="email" inputMode="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        {who?.type === 'player' && (
          <Field id={`${ID}-email-type`} label="Email belongs to">
            <Select value={emailType} onChange={(e) => setEmailType(e.target.value)}>
              <option value="self">The player</option>
              <option value="guardian">A parent or guardian</option>
            </Select>
          </Field>
        )}
      </ReasonDialog>
    </div>
  );
};

PasswordHelpDesk.propTypes = {
  /** adminAPI or superAdminAPI: both carry `helpdesk`. */
  api: PropTypes.shape({ helpdesk: PropTypes.object.isRequired }).isRequired,
  /** Super Admin: show the daily limit / reserve form. */
  canEditLimit: PropTypes.bool,
};

export default PasswordHelpDesk;
