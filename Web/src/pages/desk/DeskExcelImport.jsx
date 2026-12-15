import { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import toast from 'react-hot-toast';
import { Download, FolderOpen, LockOpen, Upload, X } from 'lucide-react';
import { deskAPI } from '@/services/user/desk.api';
import { Button, Heading, Notice, Panel, Spinner, StatusTag } from '@/components/ui';
import { APPARATUS_LABEL, ageLabel, errorText, saveBlob } from './deskShared';

const rupees = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** "2002-09-08" → "8 Sep 2002". */
export const dateWords = (iso) => {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

export const ROW_STATUS = {
  critical: ['danger', 'Not imported'],
  check: ['warning', 'Check'],
  new: ['info', 'New player'],
  registered: ['info', 'Already registered'],
  'other-level': ['info', 'Registered at another level'],
  mapped: ['success', 'Already mapped'],
};
const ORDER = ['critical', 'check', 'new', 'registered', 'other-level', 'mapped'];

const TEAM_STATE = {
  ready: ['info', 'Ready to review'],
  'unlock-needed': ['warning', 'Unlock needed'],
  'awaiting-payment': ['warning', 'Awaiting payment'],
  'all-mapped': ['success', 'All already mapped'],
  nothing: ['warning', 'Nothing to import'],
  'not-imported': ['danger', 'Not imported'],
  failed: ['danger', 'Failed'],
  submitted: ['warning', 'Submitted · awaiting payment'],
  paid: ['success', 'Paid'],
};

const PASSWORD_WORD = { ok: 'set', missing: 'missing', weak: 'too weak', ignored: 'ignored (account kept)', fill: 'set from the sheet', none: '—' };

/** One sheet row in the preview, with the answers it may need. */
const PreviewRow = ({ row, team, choices, onChoose }) => {
  const [tone, label] = ROW_STATUS[row.status] || ['info', row.status];
  const pick = choices.m?.[row.excelRow];
  const swapped = (choices.d || []).includes(row.excelRow);
  const messages = [
    ...(row.issues || []).filter((i) => i.level !== 'info' || row.status !== 'mapped').map((i) => i.message),
    ...(row.notes || []),
  ];
  return (
    <li className="grid gap-2 p-3 border border-line rounded-lg" data-testid="excel-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="type-body-s font-bold">
          {`${row.firstName} ${row.lastName}`.trim() || '(no name)'}
        </span>
        <StatusTag status={tone}>{label}</StatusTag>
      </div>
      <p className="type-caption text-fg-muted m-0">
        Row {row.excelRow}{row.number ? ` · #${row.number}` : ''}
        {' · '}{row.dateOfBirth ? dateWords(row.dateOfBirth) : (row.dobRaw || 'no date')}
        {row.age !== undefined && row.age !== null ? ` · age ${row.age}` : ''}
        {row.gender ? ` · ${row.gender === 'Male' ? 'Boy' : 'Girl'}` : ''}
        {row.ageGroup ? ` · ${ageLabel(row.ageGroup)}` : ''}
        {row.apparatus?.length ? ` · ${row.apparatus.map((a) => APPARATUS_LABEL[a] || a).join(', ')}` : ''}
        {row.player?.loginId ? ` · ${row.player.loginId}` : ''}
      </p>
      {messages.length > 0 && (
        <ul className="m-0 pl-4 type-caption">
          {messages.map((m) => <li key={m}>{m}</li>)}
        </ul>
      )}
      {!team.critical && row.status !== 'mapped' && (row.matches?.length > 0 || row.dateCheck) && (
        <div className="flex flex-wrap gap-2">
          {row.matches?.map((m) => (
            <Button key={m._id} size="sm" variant={pick === String(m._id) ? 'solid' : 'line'} disabled={Boolean(m.heldAt) && m.heldAt !== team.teamName}
              onClick={() => onChoose('m', row.excelRow, String(m._id))}>
              Use {m.loginId}{m.team ? ` (${m.team})` : ''}
            </Button>
          ))}
          {row.matches?.length > 0 && (
            <Button size="sm" variant={pick === 'new' ? 'solid' : 'line'} onClick={() => onChoose('m', row.excelRow, 'new')}>
              A different child
            </Button>
          )}
          {row.dateCheck && (
            <Button size="sm" variant={swapped ? 'solid' : 'line'} onClick={() => onChoose('d', row.excelRow)}>
              {swapped ? `Read as ${dateWords(row.dateCheck.swapped)} — undo` : `Swap day and month (${dateWords(row.dateCheck.swapped)})`}
            </Button>
          )}
        </div>
      )}
    </li>
  );
};
PreviewRow.propTypes = {
  row: PropTypes.object.isRequired, team: PropTypes.object.isRequired, choices: PropTypes.object.isRequired, onChoose: PropTypes.func.isRequired,
};

/** One team's card in the preview. */
const PreviewTeam = ({ team, choices, onChoose, onCoach }) => {
  const groups = ORDER.map((s) => [s, team.rows.filter((r) => r.status === s)]).filter(([, rows]) => rows.length);
  const coachTag = { new: ['info', 'New coach'], existing: ['success', 'Existing coach'], choose: ['warning', 'Choose the coach'] }[team.coach.state];
  const entry = { none: 'Not entered yet', open: 'Entered, open', submitted: team.entry.needsUnlock ? 'Submitted · unlock needed' : 'Submitted' }[team.entry.state];
  return (
    <Panel className="grid gap-3 p-4 min-w-0 [overflow-wrap:anywhere]" data-testid="excel-team">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={4} step="display-s">{team.teamName || 'Team'}</Heading>
        <div className="flex flex-wrap gap-2">
          <StatusTag status={coachTag[0]}>{coachTag[1]}</StatusTag>
          <StatusTag status={team.critical ? 'danger' : 'info'}>{team.critical ? 'Not imported' : `${team.totals.importable} to import`}</StatusTag>
        </div>
      </div>
      <p className="type-body-s m-0">
        {team.coach.name} · {team.coach.email}{team.coach.phone ? ` · ${team.coach.phone}` : ''}
        <br />
        <span className="text-fg-muted">
          Team: {team.team.state === 'new' ? 'new' : 'existing'} · {entry}
          {' · '}Coach password {PASSWORD_WORD[team.coach.passwords.coach]} · Player password {PASSWORD_WORD[team.coach.passwords.player]}
          {team.totals.expectedFee ? ` · expected ${rupees(team.totals.expectedFee)}` : ''}
        </span>
      </p>
      {team.critical && <Notice tone="danger" title="This team is not imported">{team.critical}</Notice>}
      {[team.team.note, ...(team.notes || [])].filter(Boolean).length > 0 && (
        <ul className="m-0 pl-4 type-caption">
          {[team.team.note, ...(team.notes || [])].filter(Boolean).map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
      {choices.c?.[team.key] && team.coach.state !== 'choose' && (
        <p className="type-caption m-0">
          {choices.c[team.key] === 'new' ? `A new coach is registered with ${team.key}.` : `Using ${team.coach.name} (${team.coach.email}).`}
          {' '}<Button size="sm" variant="ghost" onClick={() => onCoach(team.key, null)}>Change</Button>
        </p>
      )}
      {team.coach.state === 'choose' ? (
        <Notice tone="warning" title="Is this an existing coach?">
          <p className="m-0 mb-2 type-body-s">No account has {team.key}, but these coaches look the same (name or phone).</p>
          <div className="flex flex-wrap gap-2">
            {(team.coach.candidates || []).map((c) => (
              <Button key={c._id} size="sm" variant={choices.c?.[team.key] === String(c._id) ? 'solid' : 'line'} onClick={() => onCoach(team.key, String(c._id))}>
                {`${c.firstName} ${c.lastName}`} · {c.email}{c.team ? ` · ${c.team.name}` : ''}
              </Button>
            ))}
            <Button size="sm" variant={choices.c?.[team.key] === 'new' ? 'solid' : 'line'} onClick={() => onCoach(team.key, 'new')}>
              New coach with {team.key}
            </Button>
          </div>
        </Notice>
      ) : null}
      {groups.map(([status, rows]) => {
        const list = (
          <ul className="grid gap-2 m-0 p-0 list-none">
            {rows.map((r) => <PreviewRow key={r.excelRow} row={r} team={team} choices={choices} onChoose={onChoose} />)}
          </ul>
        );
        const title = `${ROW_STATUS[status][1]} (${rows.length})`;
        return status === 'mapped'
          ? <details key={status} className="grid gap-2"><summary className="type-tag cursor-pointer">{title}</summary>{list}</details>
          : <div key={status} className="grid gap-2"><p className="type-tag m-0">{title}</p>{list}</div>;
      })}
    </Panel>
  );
};
PreviewTeam.propTypes = {
  team: PropTypes.object.isRequired, choices: PropTypes.object.isRequired, onChoose: PropTypes.func.isRequired, onCoach: PropTypes.func.isRequired,
};

/**
 * "Import teams from Excel" (docs/walk-in-excel-bulk-import/PLAN.md): a
 * preview of the whole sheet that saves nothing, then Confirm, then the list
 * of teams — each goes through the desk's own review, submit and payment.
 * `bulk` lives in the desk so the list survives opening a team's form.
 */
const DeskExcelImport = ({ competitionId, bulk, onBulk, onOpen, onUnlock, onClose }) => {
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState({});
  const { file, choices, preview, result } = bulk;

  const load = async (nextChoices = choices) => {
    setBusy(true);
    try {
      const res = await deskAPI.previewExcel(competitionId, file, nextChoices);
      onBulk({ ...bulk, choices: nextChoices, preview: res.data?.data });
    } catch (error) {
      toast.error(errorText(error, 'Could not read that sheet'));
      if (!preview) onClose();
    } finally {
      setBusy(false);
    }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (!preview && !result) load(); }, []);

  // Back on the list: each team's form as it stands now (submitted, paid).
  useEffect(() => {
    if (!result) return;
    result.teams.filter((t) => t.draftId).forEach((t) => {
      deskAPI.getDraft(t.draftId)
        .then((res) => setLive((s) => ({ ...s, [t.key]: res.data?.data?.status })))
        .catch(() => {});
    });
  }, [result]);

  const choose = (kind, excelRow, value) => {
    const next = { c: { ...(choices.c || {}) }, m: { ...(choices.m || {}) }, d: [...(choices.d || [])] };
    if (kind === 'm') next.m[excelRow] = value;
    if (kind === 'd') next.d = next.d.includes(excelRow) ? next.d.filter((r) => r !== excelRow) : [...next.d, excelRow];
    load(next);
  };
  const chooseCoach = (key, value) => {
    const c = { ...(choices.c || {}) };
    if (value) c[key] = value; else delete c[key];
    load({ ...choices, c });
  };

  const report = async () => {
    try {
      const res = await deskAPI.excelReport(competitionId, file, choices);
      saveBlob(res.data, 'mallakhamb-import-report.xlsx');
    } catch (error) {
      toast.error(errorText(error, 'Could not make the report'));
    }
  };

  const confirm = async () => {
    setBusy(true);
    try {
      const res = await deskAPI.startExcel(competitionId, file, { choices, expect: preview.fingerprint });
      onBulk({ ...bulk, result: res.data?.data });
      toast.success('Teams imported — review each team');
    } catch (error) {
      const fresh = error?.response?.data?.error?.details?.preview;
      if (fresh) {
        onBulk({ ...bulk, preview: fresh });
        toast.error('Something changed since the preview. Check it and confirm again.');
      } else toast.error(errorText(error, 'Could not import the sheet'));
    } finally {
      setBusy(false);
    }
  };

  if (!preview && !result) return <div className="py-8 flex justify-center"><Spinner label="Reading the sheet" /></div>;

  if (result) {
    return (
      <Panel className="grid gap-4 p-5" aria-label="Teams from this sheet">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Heading level={3} step="display-s">Teams from {file.name}</Heading>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="line" icon={Download} onClick={report}>Report</Button>
            <Button size="sm" variant="ghost" icon={X} onClick={onClose}>Close</Button>
          </div>
        </div>
        <p className="type-body-s text-fg-muted m-0">
          Open each team to review its players, submit and take the payment. Each team pays on its own.
        </p>
        <ul className="grid gap-3 m-0 p-0 list-none">
          {result.teams.map((t) => {
            const state = live[t.key] === 'paid' ? 'paid' : live[t.key] === 'submitted' ? 'submitted' : t.state;
            const [tone, label] = TEAM_STATE[state] || ['info', state];
            return (
              <li key={t.key} className="grid gap-2 p-3 border border-line rounded-lg" data-testid="excel-team-result">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="type-body-s font-bold">{t.teamName || t.key} · {t.coachName}</span>
                  <StatusTag status={tone}>{label}</StatusTag>
                </div>
                <p className="type-caption text-fg-muted m-0">
                  {t.added !== undefined ? `${plural(t.added, 'player')} added · ` : ''}
                  {t.totals ? `${t.totals.mapped} already mapped · ${t.totals.critical} not imported` : ''}
                  {t.reason ? ` · ${t.reason}` : ''}
                </p>
                <div className="flex flex-wrap gap-2">
                  {t.draftId && state !== 'paid' && <Button size="sm" icon={FolderOpen} onClick={() => onOpen(t.draftId)}>Open</Button>}
                  {t.draftId && state === 'paid' && <Button size="sm" variant="line" icon={FolderOpen} onClick={() => onOpen(t.draftId)}>Slip</Button>}
                  {state === 'unlock-needed' && <Button size="sm" icon={LockOpen} onClick={() => onUnlock(t)}>Unlock</Button>}
                </div>
              </li>
            );
          })}
        </ul>
      </Panel>
    );
  }

  const { totals } = preview;
  const canConfirm = preview.teams.some((t) => !t.critical && t.coach.state !== 'choose' && t.totals.importable > 0);
  return (
    <Panel className="grid gap-4 p-5" aria-label="Sheet preview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={3} step="display-s">Preview: {file.name}</Heading>
        <Button size="sm" variant="ghost" icon={X} onClick={onClose}>Cancel</Button>
      </div>
      <Notice tone="info" title="Nothing is saved yet">
        {plural(totals.teams, 'team')} · {plural(totals.rows, 'row')} · {totals.mapped} already mapped · {totals.new} new
        {' · '}{totals.registered + totals['other-level']} already registered · {totals.check} to check · {totals.critical} not imported
        {totals.expectedFee ? ` · expected ${rupees(totals.expectedFee)}` : ''}
        {preview.competition?.inviteOnly ? ' · Invite-only competition: the desk entry counts as the invitation.' : ''}
      </Notice>
      {busy && <Spinner label="Checking" />}
      {preview.teams.map((t) => <PreviewTeam key={t.key} team={t} choices={choices} onChoose={choose} onCoach={chooseCoach} />)}
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <Button variant="line" icon={Download} onClick={report}>Download report</Button>
        <Button icon={Upload} loading={busy} disabled={!canConfirm} onClick={confirm}>
          Confirm import ({plural(preview.teams.filter((t) => !t.critical && t.coach.state !== 'choose' && t.totals.importable > 0).length, 'team')} · {plural(totals.importable, 'player')})
        </Button>
      </div>
    </Panel>
  );
};

DeskExcelImport.propTypes = {
  competitionId: PropTypes.string.isRequired,
  bulk: PropTypes.shape({ file: PropTypes.object.isRequired, choices: PropTypes.object, preview: PropTypes.object, result: PropTypes.object }).isRequired,
  onBulk: PropTypes.func.isRequired,
  onOpen: PropTypes.func.isRequired,
  onUnlock: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};

export default DeskExcelImport;
