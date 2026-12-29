import { useState } from 'react';
import PropTypes from 'prop-types';
import toast from 'react-hot-toast';
import { Check, RefreshCw, X } from 'lucide-react';
import { superAdminAPI } from '@/services/api';
import { Button, ConfirmDialog, EmptyState, Field, Heading, Panel, SearchField, Spinner, Tag, TextLink, Textarea } from '@/components/ui';
import { ageGroupLabelFrom } from '@/utils/competition/ageEligibility';
import { TYPE_LABELS } from '@/utils/competition/competitionForm';
import { levelLabel } from '@/utils/competition/levels';
import { formatFeeWindowDate } from '@/utils/scoring/competitionFee';
import { matchesSearch } from '@/utils/ui/search';
import '@/components/account/account.css';

/**
 * Management → Requests: organisers asking to run their meet here
 * (docs/competition-requests-plan.md). Approving creates the competition.
 */

const STATUS = { pending: ['Waiting', 'accent'], approved: ['Approved', 'neutral'], rejected: ['Rejected', 'neutral'] };
const listOf = (response, key) => {
  const data = response.data?.data || response.data;
  return Array.isArray(data) ? data : (data?.[key] || []);
};
const when = (date) => (date ? new Date(date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const rupees = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

const detailRows = (c) => [
  ['Level', levelLabel(c.level)],
  ['Place', c.place],
  ['Dates', `${formatFeeWindowDate(c.startDate)} to ${formatFeeWindowDate(c.endDate)}`],
  ['Opens for payment', c.registrationOpenDate ? formatFeeWindowDate(c.registrationOpenDate) : 'Straight away'],
  ['Last date to pay', c.feeDueDate ? formatFeeWindowDate(c.feeDueDate) : 'Not set'],
  ['Base fee', `${rupees(c.playerFee)} per player`],
  ['Late fee', c.lateFee ? `${rupees(c.lateFee)} per player` : 'None'],
  ['Apparatus fees', Object.entries(c.apparatusFees || {}).map(([name, fee]) => `${name} ${rupees(fee)}`).join(', ') || 'None'],
  ['Max team size', `${c.maxTeamSize} players per age group`],
  ...(c.competitionTypes || []).map((type) => {
    const by = c.apparatusByGender?.[type] || {};
    return [TYPE_LABELS[type] || type, `Male: ${(by.Male || []).join(', ') || 'none'}. Female: ${(by.Female || []).join(', ') || 'none'}.`];
  }),
  ...['Male', 'Female'].map((gender) => [`Age groups, ${gender === 'Male' ? 'boys' : 'girls'}`,
    (c.ageGroups || []).filter((g) => g.gender === gender).map((g) => ageGroupLabelFrom(g.ageGroup, c.customAgeGroups)).join(', ') || 'None']),
  ...(c.customAgeGroups || []).map((g) => [`"${g.label}"`, `Ages ${g.minAge ?? 'any'} to ${g.maxAge ?? 'any'}`]),
  ['Description', c.description || 'None'],
];

const ApproveDialog = ({ request, onClose, onDone }) => {
  const [giveAccess, setGiveAccess] = useState(true);
  const [admins, setAdmins] = useState(null);
  const [picked, setPicked] = useState([]);
  const [query, setQuery] = useState('');
  const { requester, competition } = request;

  const loadAdmins = async () => {
    try {
      setAdmins(listOf(await superAdminAPI.getAllAdmins(), 'admins').filter((a) => a.role !== 'superadmin' && a.isActive !== false));
    } catch { toast.error('Could not load the admins'); }
  };
  const toggle = (id) => setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <ConfirmDialog open onClose={onClose} title={`Approve ${competition.name}?`} confirmText="Approve and create"
      onConfirm={() => onDone(() => superAdminAPI.competitionRequests.approve(request._id, { giveRequesterAccess: giveAccess, adminIds: picked }))}>
      <div className="grid gap-4">
        <p className="type-body-s m-0">
          The competition is created at once and coaches can see it. The email address is not verified, so call{' '}
          <TextLink href={`tel:${requester.phone.replace(/[^\d+]/g, '')}`}>{requester.phone}</TextLink> first.
        </p>
        <label className="flex items-start gap-3 min-h-[var(--control-h)] cursor-pointer">
          <input type="checkbox" className="mt-1 w-5 h-5 flex-none" checked={giveAccess} onChange={(e) => setGiveAccess(e.target.checked)} />
          <span className="type-body-s min-w-0 break-words">
            Give {requester.name} (<span className="break-all">{requester.email}</span>) Admin access to this competition
          </span>
        </label>
        {admins === null ? (
          <Button variant="line" size="sm" className="justify-self-start" onClick={loadAdmins}>Add other admins</Button>
        ) : (
          <fieldset className="grid gap-2 m-0 p-0 border-0 min-w-0">
            <legend className="type-tag mb-2">Other admins</legend>
            <SearchField value={query} onChange={setQuery} placeholder="Search admins…" />
            <div className="grid max-h-48 overflow-y-auto">
              {admins.filter((a) => matchesSearch(query, a.name, a.email)).map((a) => (
                <label key={a._id} className="flex items-center gap-3 min-h-[var(--control-h)] cursor-pointer">
                  <input type="checkbox" className="w-5 h-5 flex-none" checked={picked.includes(a._id)} onChange={() => toggle(a._id)} />
                  <span className="type-body-s min-w-0 break-all">{a.name} ({a.email})</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {!giveAccess && picked.length === 0 && <p className="type-caption text-fg-muted m-0">Only you will be able to manage it.</p>}
      </div>
    </ConfirmDialog>
  );
};

const RejectDialog = ({ request, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  return (
    <ConfirmDialog open onClose={onClose} tone="danger" title={`Reject ${request.competition.name}?`} confirmText="Reject"
      onConfirm={() => onDone(() => superAdminAPI.competitionRequests.reject(request._id, reason))}>
      <Field label="Reason" required help={`Emailed to ${request.requester.email}.`}>
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
      </Field>
    </ConfirmDialog>
  );
};

const dialogProps = { request: PropTypes.object.isRequired, onClose: PropTypes.func.isRequired, onDone: PropTypes.func.isRequired };
ApproveDialog.propTypes = dialogProps;
RejectDialog.propTypes = dialogProps;

/** `requests` is null while loading; `reload` fetches them again. */
const CompetitionRequests = ({ requests, reload }) => {
  const [deciding, setDeciding] = useState(null); // { request, action }

  // ConfirmDialog shows a thrown message inside the dialog.
  const decide = async (call) => {
    let response;
    try {
      response = await call();
    } catch (error) {
      throw new Error(error.response?.data?.error?.message || error.response?.data?.message || 'That did not work. Try again.', { cause: error });
    }
    toast.success(response.data?.message || 'Done');
    await reload();
  };

  const Decision = deciding?.action === 'approve' ? ApproveDialog : RejectDialog;
  return (
    <Panel aria-labelledby="competition-requests-title">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div className="grid gap-1">
          <Heading level={2} step="display-m"><span id="competition-requests-title">Requests</span></Heading>
          <p className="type-caption text-fg-muted m-0">Organisers asking to run their competition here. Approving creates it.</p>
        </div>
        <Button variant="ghost" size="sm" icon={RefreshCw} onClick={reload}>Refresh</Button>
      </div>

      {requests === null && <Spinner label="Loading requests" />}
      {requests?.length === 0 && <EmptyState tag="No requests">Requests from the home page&apos;s Host a competition button appear here.</EmptyState>}
      {requests?.length > 0 && (
        <ul className="grid gap-3 m-0 p-0 list-none">
          {requests.map((request) => {
            const { requester, competition, status } = request;
            const [label, tone] = STATUS[status] || STATUS.pending;
            return (
              <li key={request._id} className="account-request">
                <div className="grid gap-2 min-w-0 flex-[1_1_16rem]">
                  <span className="type-body font-semibold break-words">{competition.name}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <Tag tone={tone}>{label}</Tag>
                    <span className="type-caption text-fg-secondary">
                      {levelLabel(competition.level)} · {competition.place} · {formatFeeWindowDate(competition.startDate)}
                    </span>
                  </span>
                  <span className="type-body-s break-words">
                    {requester.name}, {requester.organisation}<br />
                    <TextLink href={`tel:${requester.phone.replace(/[^\d+]/g, '')}`}>{requester.phone}</TextLink>{' · '}
                    <TextLink href={`mailto:${requester.email}`} className="break-all">{requester.email}</TextLink>
                  </span>
                  {requester.message && <span className="type-body-s break-words whitespace-pre-line">{requester.message}</span>}
                  {request.rejectReason && <span className="type-body-s break-words">Reason: {request.rejectReason}</span>}
                  <span className="type-caption text-fg-muted">
                    Sent {when(request.createdAt)}{request.decidedAt && ` · ${label} ${when(request.decidedAt)}`}
                  </span>
                  <details>
                    <summary className="type-body-s cursor-pointer min-h-[var(--control-h)] content-center">All details</summary>
                    <dl className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-x-4 gap-y-1 m-0">
                      {detailRows(competition).map(([term, value]) => (
                        <div key={term} className="contents">
                          <dt className="type-caption text-fg-muted">{term}</dt>
                          <dd className="type-body-s m-0 mb-2 sm:mb-0 break-words whitespace-pre-line min-w-0">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                </div>
                {status === 'pending' && (
                  <div className="account-request__actions">
                    <Button size="sm" icon={Check} onClick={() => setDeciding({ request, action: 'approve' })}>Approve</Button>
                    <Button size="sm" variant="line" icon={X} onClick={() => setDeciding({ request, action: 'reject' })}>Reject</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {deciding && <Decision request={deciding.request} onClose={() => setDeciding(null)} onDone={decide} />}
    </Panel>
  );
};

CompetitionRequests.propTypes = { requests: PropTypes.array, reload: PropTypes.func.isRequired };

export default CompetitionRequests;
