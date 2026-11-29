import { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import toast from 'react-hot-toast';
import { Award, Save } from 'lucide-react';
import { Button, Field, Notice, Select, Spinner } from '@/components/ui';
import { superAdminCertificatesAPI as api } from '@/services/certificates.api';

/**
 * "Participation certificates" inside the Super Admin's competition edit
 * dialog (owner, 2026-11-29: "while configuring the competition there must be
 * an option"). Switch on + pick a verified template; saved on its own button,
 * so the competition's own Update is untouched. Everything else (QR, public
 * code, emails) lives on the Certificates tab.
 */
export default function CompetitionCertificateSection({ competitionId }) {
  const [state, setState] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [enabled, setEnabled] = useState(false);
  const [templateId, setTemplateId] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([api.settings(competitionId), api.templates()]).then(([s, t]) => {
      if (!alive) return;
      const d = s.data.data;
      setState(d);
      setEnabled(!!d.settings.enabled);
      setTemplateId(d.settings.template ? String(d.settings.template) : '');
      setTemplates(t.data.data.filter((x) => x.status === 'verified'));
    }).catch(() => alive && setState({ error: true }));
    return () => { alive = false; };
  }, [competitionId]);

  if (!state) return <Spinner label="Loading certificate settings" />;
  if (state.error) return <p className="type-caption text-fg-muted m-0">Certificate settings could not be loaded. Use the Certificates tab.</p>;

  const changed = enabled !== !!state.settings.enabled || templateId !== (state.settings.template ? String(state.settings.template) : '');
  const save = async () => {
    setSaving(true);
    try {
      const res = await api.saveSettings(competitionId, { enabled, templateId: templateId || null });
      setState(res.data.data);
      toast.success(enabled ? 'Participation certificates switched on' : 'Certificate settings saved');
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-3" data-testid="competition-certificates">
      <p className="type-tag m-0 text-accent-fg flex items-center gap-2"><Award className="w-4 h-4" aria-hidden="true" /> Participation certificates</p>
      <label className="flex items-start gap-2 type-body-s">
        <input type="checkbox" className="mt-1 w-5 h-5" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span>Give every player a participation certificate once their score is published (once per competition). Coaches and players get them from the Certificates page and QR code.</span>
      </label>
      <Field label="Certificate template">
        <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)} aria-label="Certificate template">
          <option value="">{templates.length ? 'Choose a verified template' : 'No verified template yet: add one on the Certificates tab'}</option>
          {templates.map((t) => <option key={t._id} value={t._id}>{t.name} (v{t.version})</option>)}
        </Select>
      </Field>
      {state.warnings?.length > 0 && (
        <Notice tone="warning"><ul className="m-0 pl-4">{state.warnings.map((w) => <li key={w}>{w}</li>)}</ul></Notice>
      )}
      <div>
        <Button size="sm" icon={Save} loading={saving} disabled={!changed || (enabled && !templateId)} onClick={save}>Save certificate settings</Button>
      </div>
    </div>
  );
}

CompetitionCertificateSection.propTypes = { competitionId: PropTypes.string.isRequired };
