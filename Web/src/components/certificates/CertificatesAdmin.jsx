import { useCallback, useEffect, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import toast from 'react-hot-toast';
import { Ban, Copy, Download, Eye, PencilLine, Printer, QrCode, RefreshCw, RotateCcw, Save, Undo2 } from 'lucide-react';
import {
  Button, ConfirmDialog, Dialog, EmptyState, Field, Heading, Input, Notice, Panel, Select, Spinner, Stat, Tabs, TextLink,
} from '@/components/ui';
import CertificateList from './CertificateList';
import CertificateEmailDesk from './CertificateEmailDesk';
import TemplateLibrary from './TemplateLibrary';
import { blobErrorMessage, fileNameOf, openBlob, saveBlob } from '@/services/certificates.api';

/**
 * Certificates tab of the Super Admin and Admin dashboards
 * (docs/participation-certificates-plan.md §1, §2A).
 *
 *   Certificates   every certificate of the meet: view, download, ZIP;
 *                  Super Admin also corrects and revokes
 *   Email coaches  the manual, budgeted bulk email desk
 *   Settings & QR  on/off + template + public code (Super Admin edits),
 *                  the public link, QR code and the A4 poster
 *   Templates      the template library (Super Admin only)
 *
 * The server decides scope: an Admin only reaches the meets they run.
 */

const SECTIONS_ADMIN = [
  { id: 'list', label: 'Certificates' },
  { id: 'email', label: 'Email coaches' },
  { id: 'settings', label: 'Settings & QR' },
];
const SECTIONS_SUPER = [...SECTIONS_ADMIN, { id: 'templates', label: 'Templates' }];

function SettingsPanel({ api, competitionId, isSuperAdmin, onChanged }) {
  const [data, setData] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [qr, setQr] = useState(null);
  const [resetOpen, setResetOpen] = useState(false);

  const load = useCallback(async () => {
    const res = await api.settings(competitionId);
    const d = res.data.data;
    setData(d);
    setForm({ enabled: !!d.settings.enabled, templateId: d.settings.template ? String(d.settings.template) : '', publicCode: d.settings.publicCode, paused: !!d.settings.paused });
    if (isSuperAdmin) {
      const t = await api.templates();
      setTemplates(t.data.data.filter((x) => x.status === 'verified'));
    }
  }, [api, competitionId, isSuperAdmin]);

  useEffect(() => { setData(null); load().catch((e) => toast.error(e?.response?.data?.error?.message || 'Could not load settings')); }, [load]);

  // A data: URL, not a blob: one — the CSP's img-src allows data: only.
  useEffect(() => {
    let alive = true;
    api.qr(competitionId).then((res) => {
      const reader = new FileReader();
      reader.onload = () => { if (alive) setQr(reader.result); };
      reader.readAsDataURL(res.data);
    }).catch(() => alive && setQr(null));
    return () => { alive = false; };
  }, [api, competitionId, data?.settings?.publicCode]);

  const save = async () => {
    setSaving(true);
    try {
      await api.saveSettings(competitionId, {
        enabled: form.enabled, paused: form.paused, publicCode: form.publicCode.trim().toLowerCase(), templateId: form.templateId || null,
      });
      toast.success('Certificate settings saved');
      await load();
      onChanged?.();
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(data.publicUrl); toast.success('Link copied'); } catch { toast(data.publicUrl); }
  };
  const poster = async () => {
    try { const res = await api.poster(competitionId); openBlob(res.data, 'Certificates poster.pdf'); } catch (e) { toast.error(await blobErrorMessage(e, 'Could not make the poster')); }
  };
  const qrDownload = async () => {
    try { const res = await api.qr(competitionId); saveBlob(res.data, fileNameOf(res, 'Certificates QR.png')); } catch (e) { toast.error(await blobErrorMessage(e, 'Could not download the QR code')); }
  };
  const resetDry = async () => {
    try {
      const res = await api.resetDryRun(competitionId);
      toast.success(`Removed ${res.data.data.certificates} dry-run certificate(s) and ${res.data.data.emails} email record(s)`);
      setResetOpen(false);
      load();
      onChanged?.();
    } catch (e) { toast.error(e?.response?.data?.error?.message || 'Could not reset'); }
  };

  if (!data || !form) return <Spinner label="Loading settings" />;
  const s = data.settings;
  const changed = form.enabled !== !!s.enabled || form.paused !== !!s.paused || form.publicCode !== s.publicCode || form.templateId !== (s.template ? String(s.template) : '');

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]" data-testid="certificate-settings">
      <div className="grid gap-4 content-start">
        {data.mode !== 'live' && (
          <Notice tone="warning" title={data.mode === 'dry-run' ? 'Dry run on this server' : 'Certificates are off on this server'}>
            {data.mode === 'dry-run'
              ? 'Certificates are issued but hidden from the public page, and coach emails go to the test address only.'
              : 'Nothing is issued or emailed (CERTIFICATES_MODE=off).'}
          </Notice>
        )}
        <Panel className="grid gap-3">
          <Heading level={3} step="body" className="m-0">Participation certificates for this competition</Heading>
          <label className="flex items-start gap-2 type-body">
            <input type="checkbox" className="mt-1 w-5 h-5" disabled={!isSuperAdmin} checked={form.enabled}
              onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))} data-testid="certificates-enabled" />
            <span>Issue a participation certificate to every player once their score is published (once per competition).</span>
          </label>
          <Field label="Template" help={isSuperAdmin ? 'Only verified templates can be used.' : null}>
            {isSuperAdmin ? (
              <Select value={form.templateId} onChange={(e) => setForm((f) => ({ ...f, templateId: e.target.value }))} aria-label="Template">
                <option value="">Choose a verified template</option>
                {templates.map((t) => <option key={t._id} value={t._id}>{t.name} (v{t.version})</option>)}
              </Select>
            ) : (
              <Input value={data.template ? data.template.name : 'None'} disabled />
            )}
          </Field>
          <Field label="Public code" help="Used in the public link and QR code. 3–24 letters, digits or dashes.">
            <Input value={form.publicCode} disabled={!isSuperAdmin} onChange={(e) => setForm((f) => ({ ...f, publicCode: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24) }))} />
          </Field>
          <label className="flex items-start gap-2 type-body-s">
            <input type="checkbox" className="mt-1 w-5 h-5" disabled={!isSuperAdmin} checked={form.paused}
              onChange={(e) => setForm((f) => ({ ...f, paused: e.target.checked }))} />
            <span>Pause: hide this competition from the public page and stop issuing. Nothing already issued is lost.</span>
          </label>
          {data.warnings?.length > 0 && (
            <Notice tone="warning" title="Check the template">
              <ul className="m-0 pl-4">{data.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </Notice>
          )}
          {isSuperAdmin && <div><Button icon={Save} loading={saving} disabled={!changed} onClick={save}>Save settings</Button></div>}
          {!isSuperAdmin && <p className="type-caption text-fg-muted m-0">Only the Super Admin changes these settings.</p>}
        </Panel>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Stat label="Issued" value={data.counts.issued} />
          <Stat label="Downloads" value={data.counts.downloads} />
          <Stat label="Revoked" value={data.counts.revoked} />
          <Stat label="Dry run" value={data.counts.dryRun} />
        </div>
        {isSuperAdmin && data.counts.dryRun > 0 && (
          <div><Button variant="danger" size="sm" icon={RotateCcw} onClick={() => setResetOpen(true)}>Remove dry-run certificates</Button></div>
        )}
      </div>
      <Panel className="grid gap-3 content-start justify-items-start">
        <Heading level={3} step="body" className="m-0">Public page &amp; QR</Heading>
        {qr ? <img src={qr} alt={`QR code for ${data.publicUrl}`} className="w-48 h-48 bg-surface" /> : <QrCode aria-hidden="true" className="w-12 h-12 text-fg-muted" />}
        <TextLink href={data.publicUrl} target="_blank" rel="noopener" className="break-all type-caption">{data.publicUrl}</TextLink>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="line" icon={Copy} onClick={copy}>Copy link</Button>
          <Button size="sm" variant="line" icon={Download} onClick={qrDownload}>QR (PNG)</Button>
          <Button size="sm" icon={Printer} onClick={poster}>A4 poster</Button>
        </div>
        {!s.enabled && <p className="type-caption text-fg-muted m-0">The page shows this competition once certificates are switched on and the first one is issued.</p>}
      </Panel>
      <ConfirmDialog open={resetOpen} onClose={() => setResetOpen(false)} onConfirm={resetDry} title="Remove dry-run certificates?" confirmText="Remove" tone="danger">
        The {data.counts.dryRun} certificate(s) issued during the dry run, and their test emails, are deleted. Real ones are not touched.
      </ConfirmDialog>
    </div>
  );
}
SettingsPanel.propTypes = { api: PropTypes.object.isRequired, competitionId: PropTypes.string.isRequired, isSuperAdmin: PropTypes.bool, onChanged: PropTypes.func };

function CorrectDialog({ item, onClose, onSave }) {
  const [name, setName] = useState(item?.name || '');
  const [team, setTeam] = useState(item?.team || '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setName(item?.name || ''); setTeam(item?.team || ''); setReason(''); }, [item]);
  if (!item) return null;
  const changes = {};
  if (name.trim() && name.trim() !== item.name) changes.fullName = name.trim();
  if (team.trim() && team.trim() !== item.team) changes.teamName = team.trim();
  return (
    <Dialog
      open={!!item}
      onClose={onClose}
      title={`Correct ${item.name}`}
      actions={(
        <>
          <Button variant="line" onClick={onClose}>Cancel</Button>
          <Button
            loading={busy}
            disabled={!Object.keys(changes).length || !reason.trim()}
            onClick={async () => { setBusy(true); try { await onSave({ ...changes, reason: reason.trim() }); } finally { setBusy(false); } }}
          >
            Save
          </Button>
        </>
      )}
    >
      <div className="grid gap-3">
        <Field label="Name on the certificate"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
        <Field label="Team / institution"><Input value={team} onChange={(e) => setTeam(e.target.value)} maxLength={120} /></Field>
        <Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="e.g. spelling corrected by the coach" /></Field>
        <p className="type-caption text-fg-muted m-0">The same link then gives the corrected certificate. Recorded in History.</p>
      </div>
    </Dialog>
  );
}
CorrectDialog.propTypes = { item: PropTypes.object, onClose: PropTypes.func.isRequired, onSave: PropTypes.func.isRequired };

export default function CertificatesAdmin({ api, isSuperAdmin = false, competitions = [], competitionId: fixedId = null }) {
  const [section, setSection] = useState('list');
  const [picked, setPicked] = useState(fixedId || '');
  const [reloadKey, setReloadKey] = useState(0);
  const [correcting, setCorrecting] = useState(null);
  const [revoking, setRevoking] = useState(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [issuing, setIssuing] = useState(false);
  const competitionId = fixedId || picked;

  useEffect(() => { if (fixedId) setPicked(fixedId); }, [fixedId]);

  const sections = isSuperAdmin ? SECTIONS_SUPER : SECTIONS_ADMIN;
  const meetOptions = useMemo(() => competitions.map((c) => ({ value: String(c._id), label: `${c.name}${c.year ? ` (${c.year})` : ''}${c.place ? ` — ${c.place}` : ''}` })), [competitions]);

  const load = useCallback(async (p) => (await api.list(competitionId, p)).data.data, [api, competitionId]);
  const view = async (item) => {
    try { const res = await api.pdf(item.id); openBlob(res.data, `Certificate - ${item.name}.pdf`); } catch (e) { toast.error(await blobErrorMessage(e, 'Could not open')); }
  };
  const download = async (item) => {
    try { const res = await api.pdf(item.id, true); saveBlob(res.data, fileNameOf(res, `Certificate - ${item.name}.pdf`)); } catch (e) { toast.error(await blobErrorMessage(e, 'Could not download')); }
  };
  const zip = async (p) => {
    try { const res = await api.zip(competitionId, p); saveBlob(res.data, fileNameOf(res, 'Certificates.zip')); } catch (e) { toast.error(await blobErrorMessage(e, 'Could not make the ZIP')); }
  };
  const issueNow = async () => {
    setIssuing(true);
    try {
      const res = await api.issueNow(competitionId);
      const r = res.data.data;
      toast.success(r.reason === 'disabled' ? 'Certificates are not switched on for this competition' : `${r.issued} new certificate(s) issued`);
      setReloadKey((k) => k + 1);
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not issue');
    } finally {
      setIssuing(false);
    }
  };
  const revoke = async () => {
    try {
      await api.revoke(revoking.id, revoking.status === 'revoked' ? { restore: true } : { reason: revokeReason.trim() });
      toast.success(revoking.status === 'revoked' ? 'Certificate restored' : 'Certificate revoked');
      setRevoking(null);
      setRevokeReason('');
      setReloadKey((k) => k + 1);
    } catch (e) { toast.error(e?.response?.data?.error?.message || 'Could not change it'); }
  };

  return (
    <div className="grid gap-4" data-testid="certificates-admin">
      {isSuperAdmin && !fixedId && (
        <Panel>
          <Field label="Competition">
            <Select value={picked} onChange={(e) => setPicked(e.target.value)} aria-label="Competition">
              <option value="">Choose a competition</option>
              {meetOptions.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </Select>
          </Field>
        </Panel>
      )}

      <Tabs label="Certificates" tabs={sections} value={section} onChange={setSection} idBase="certs" />

      {section === 'templates' && isSuperAdmin && <TemplateLibrary api={api} />}

      {section !== 'templates' && !competitionId && (
        <EmptyState tag="Pick a competition">{isSuperAdmin ? 'Choose a competition above.' : 'Select your competition first.'}</EmptyState>
      )}

      {section === 'list' && competitionId && (
        <Panel>
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <Button size="sm" variant="line" icon={RefreshCw} loading={issuing} onClick={issueNow}>Issue now</Button>
            <p className="type-caption text-fg-muted m-0">Certificates are issued automatically a little after scores are published. &quot;Issue now&quot; does it immediately.</p>
          </div>
          <CertificateList
            key={competitionId}
            load={load}
            reloadKey={reloadKey}
            onZip={zip}
            showStatus
            renderActions={(item) => (
              <>
                <Button size="sm" variant="line" icon={Eye} onClick={() => view(item)} aria-label={`View certificate of ${item.name}`}>View</Button>
                <Button size="sm" icon={Download} onClick={() => download(item)} aria-label={`Download certificate of ${item.name}`}>Download</Button>
                {isSuperAdmin && <Button size="sm" variant="ghost" icon={PencilLine} onClick={() => setCorrecting(item)}>Correct</Button>}
                {isSuperAdmin && (
                  <Button size="sm" variant="ghost" icon={item.status === 'revoked' ? Undo2 : Ban} onClick={() => { setRevoking(item); setRevokeReason(''); }}>
                    {item.status === 'revoked' ? 'Restore' : 'Revoke'}
                  </Button>
                )}
              </>
            )}
          />
        </Panel>
      )}

      {section === 'email' && competitionId && <CertificateEmailDesk api={api} competitionId={competitionId} />}
      {section === 'settings' && competitionId && (
        <SettingsPanel api={api} competitionId={competitionId} isSuperAdmin={isSuperAdmin} onChanged={() => setReloadKey((k) => k + 1)} />
      )}

      <CorrectDialog
        item={correcting}
        onClose={() => setCorrecting(null)}
        onSave={async (changes) => {
          try {
            await api.correct(correcting.id, changes);
            toast.success('Certificate corrected');
            setCorrecting(null);
            setReloadKey((k) => k + 1);
          } catch (e) { toast.error(e?.response?.data?.error?.message || 'Could not correct'); }
        }}
      />
      <Dialog
        open={!!revoking}
        onClose={() => setRevoking(null)}
        title={revoking?.status === 'revoked' ? `Restore ${revoking?.name}?` : `Revoke ${revoking?.name}?`}
        tone={revoking?.status === 'revoked' ? 'default' : 'danger'}
        actions={(
          <>
            <Button variant="line" onClick={() => setRevoking(null)}>Cancel</Button>
            <Button variant={revoking?.status === 'revoked' ? 'solid' : 'danger'} disabled={revoking?.status !== 'revoked' && !revokeReason.trim()} onClick={revoke}>
              {revoking?.status === 'revoked' ? 'Restore' : 'Revoke'}
            </Button>
          </>
        )}
      >
        {revoking?.status === 'revoked' ? (
          <p className="m-0">The certificate shows on the public page again.</p>
        ) : (
          <div className="grid gap-3">
            <p className="m-0">The certificate disappears from the public page and the coach&apos;s list. It is never issued again for this player automatically.</p>
            <Field label="Reason" required><Input value={revokeReason} onChange={(e) => setRevokeReason(e.target.value)} maxLength={200} /></Field>
          </div>
        )}
      </Dialog>
    </div>
  );
}

CertificatesAdmin.propTypes = {
  api: PropTypes.object.isRequired,
  isSuperAdmin: PropTypes.bool,
  competitions: PropTypes.array,
  competitionId: PropTypes.string,
};
