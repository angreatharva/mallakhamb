import { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import toast from 'react-hot-toast';
import { Archive, FileUp, PencilRuler } from 'lucide-react';
import { Button, ConfirmDialog, EmptyState, Field, Input, Notice, Panel, Spinner, StatusTag, Tag } from '@/components/ui';
import TemplateEditor from './TemplateEditor';

/**
 * Super Admin → Certificates → Templates (docs/participation-certificates-plan.md §1, §3).
 * Upload a PDF / PNG / JPEG; the server finds the fields it can; the editor
 * opens on the new draft. Verified templates can be picked for a meet.
 */
export default function TemplateLibrary({ api }) {
  const [templates, setTemplates] = useState(null);
  const [open, setOpen] = useState(null);
  const [name, setName] = useState('');
  const [uploading, setUploading] = useState(false);
  const [notes, setNotes] = useState([]);
  const [archiving, setArchiving] = useState(null);
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    try {
      setTemplates((await api.templates()).data.data);
    } catch {
      setTemplates([]);
      toast.error('Could not load templates');
    }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  const upload = async (file) => {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { toast.error('The file is larger than 8 MB'); return; }
    setUploading(true);
    try {
      const res = await api.upload(file, name.trim() || undefined);
      const { template, notes: n } = res.data.data;
      setNotes(n || []);
      setName('');
      toast.success(template.fields?.length ? `Uploaded. ${template.fields.length} field(s) found.` : 'Uploaded. Add the fields by hand.');
      await load();
      setOpen(template._id);
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Upload failed');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const archive = async () => {
    try {
      await api.archive(archiving._id);
      toast.success('Template archived');
      setArchiving(null);
      load();
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not archive');
      setArchiving(null);
    }
  };

  if (open) {
    return (
      <>
        {notes.length > 0 && (
          <Notice tone="info" title="About this upload" className="mb-4">
            <ul className="m-0 pl-4">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
          </Notice>
        )}
        <TemplateEditor
          api={api}
          templateId={open}
          onBack={() => { setOpen(null); setNotes([]); load(); }}
          onChanged={(newId) => { load(); if (newId) setOpen(newId); }}
        />
      </>
    );
  }

  return (
    <div className="grid gap-4" data-testid="template-library">
      <Panel className="grid gap-3">
        <p className="type-body m-0">
          Upload the certificate design as a <strong>PDF</strong> (best: the fields are found automatically), or a PNG / JPEG.
          Then check the boxes, preview the samples and verify it.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Name (optional)" className="flex-1 min-w-56">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Encouragement – English" maxLength={120} />
          </Field>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,image/png,image/jpeg"
            className="sr-only"
            id="certificate-template-file"
            data-testid="template-file"
            onChange={(e) => upload(e.target.files?.[0])}
          />
          <Button icon={FileUp} loading={uploading} onClick={() => fileRef.current?.click()}>Upload template</Button>
        </div>
      </Panel>

      {!templates && <Spinner label="Loading templates" />}
      {templates && templates.length === 0 && <EmptyState tag="No templates yet">Upload your first certificate design above.</EmptyState>}
      {templates && templates.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2 list-none m-0 p-0">
          {templates.map((t) => (
            <li key={t._id} className="ui-panel grid gap-2 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="type-body font-semibold m-0 break-words">{t.name}</p>
                  <p className="type-caption text-fg-muted m-0">
                    {t.source?.kind === 'image' ? 'Image' : 'PDF'} · {t.fields?.length || 0} field(s) · v{t.version}
                    {t.meets ? ` · used by ${t.meets} competition(s)` : ''}
                  </p>
                </div>
                <StatusTag status={t.status === 'verified' ? 'success' : 'warning'}>{t.status === 'verified' ? 'Verified' : 'Draft'}</StatusTag>
              </div>
              {t.detectedBy === 'text-layer' && <div><Tag>Fields found automatically</Tag></div>}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" icon={PencilRuler} onClick={() => setOpen(t._id)}>{t.status === 'verified' ? 'Open' : 'Edit & verify'}</Button>
                <Button size="sm" variant="ghost" icon={Archive} onClick={() => setArchiving(t)}>Archive</Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={!!archiving}
        onClose={() => setArchiving(null)}
        onConfirm={archive}
        title="Archive this template?"
        confirmText="Archive"
        tone="danger"
      >
        It disappears from the list. Certificates already issued with it can still be downloaded.
      </ConfirmDialog>
    </div>
  );
}

TemplateLibrary.propTypes = { api: PropTypes.object.isRequired };
