import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import toast from 'react-hot-toast';
import { ArrowLeft, BadgeCheck, Copy, Eye, Plus, Save, Trash2 } from 'lucide-react';
import {
  Button, ConfirmDialog, Dialog, Field, Heading, Input, Notice, Panel, Select, Spinner, StatusTag, Tag,
} from '@/components/ui';
import PdfPage, { usePdfDocument } from './PdfPage';
import { blobErrorMessage } from '@/services/certificates.api';
import { DEFAULT_INK } from './certificateInk';

/**
 * The certificate template editor (docs/participation-certificates-plan.md §1, §4).
 *
 * The template is drawn with pdf.js; every field is a box laid over it in PDF
 * points (origin bottom-left, as the server draws). Drag a box to move it,
 * drag its corner to resize it. Text fields print a value (player name, team…);
 * choice fields strike through (or circle / tick) the options that do not
 * apply — Men's / Women's, Pole / Rope.
 *
 * Verify is the last step: it renders sample certificates, the Super Admin
 * looks at them and confirms, and the template locks. A verified template is
 * read-only here; "Duplicate & edit" makes a new draft.
 */

const round = (n) => Math.round(n * 10) / 10;
const uid = () => Math.random().toString(36).slice(2, 8);

function Box({ rect, scale, pageH, selected, label, tone, onMove, onSelect, testId, labelBelow = false }) {
  const start = useRef(null);
  const style = {
    left: rect.x * scale,
    top: (pageH - rect.y - rect.h) * scale,
    width: Math.max(6, rect.w * scale),
    height: Math.max(6, rect.h * scale),
  };
  const down = (mode) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    onSelect();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    start.current = { mode, x: e.clientX, y: e.clientY, rect: { ...rect } };
  };
  const move = (e) => {
    if (!start.current) return;
    const dx = (e.clientX - start.current.x) / scale;
    const dy = (e.clientY - start.current.y) / scale;
    const r = start.current.rect;
    if (start.current.mode === 'move') onMove({ ...r, x: round(r.x + dx), y: round(r.y - dy) });
    else onMove({ ...r, w: round(Math.max(4, r.w + dx)), h: round(Math.max(4, r.h + dy)), y: round(r.y - dy) });
  };
  const up = () => { start.current = null; };
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      data-testid={testId}
      onPointerDown={down('move')}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 10 : 1;
        const k = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
        if (k) { e.preventDefault(); onSelect(); onMove({ ...rect, x: round(rect.x + k[0]), y: round(rect.y + k[1]) }); }
      }}
      className="absolute touch-none cursor-move"
      style={{
        ...style,
        border: `2px ${selected ? 'solid' : 'dashed'} ${tone === 'choice' ? 'rgb(var(--cat-pink))' : 'rgb(var(--accent))'}`,
        background: selected ? 'rgb(var(--cat-pink) / 0.12)' : 'transparent',
        borderRadius: 3,
      }}
    >
      <span
        className={`absolute left-0 ${labelBelow ? '-bottom-5' : '-top-5'} whitespace-nowrap type-caption px-1 rounded-sm`}
        style={{ background: 'rgb(var(--bg))', color: 'var(--fg)' }}
      >
        {label}
      </span>
      <span
        onPointerDown={down('resize')}
        className="absolute -right-1.5 -bottom-1.5 w-3 h-3 cursor-nwse-resize rounded-sm"
        style={{ background: 'rgb(var(--accent))' }}
        aria-hidden="true"
      />
    </div>
  );
}
Box.propTypes = {
  rect: PropTypes.object.isRequired, scale: PropTypes.number.isRequired, pageH: PropTypes.number.isRequired,
  selected: PropTypes.bool, label: PropTypes.string, tone: PropTypes.string, onMove: PropTypes.func.isRequired, labelBelow: PropTypes.bool,
  onSelect: PropTypes.func.isRequired, testId: PropTypes.string,
};

export default function TemplateEditor({ api, templateId, onBack, onChanged }) {
  const [template, setTemplate] = useState(null);
  const [catalogue, setCatalogue] = useState(null);
  const [pdf, setPdf] = useState(null);
  const [fields, setFields] = useState([]);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [seenPreview, setSeenPreview] = useState(false);
  const [confirmVerify, setConfirmVerify] = useState(false);
  const { doc, error: pdfError } = usePdfDocument(pdf);
  const { doc: previewDoc } = usePdfDocument(preview?.data || null);

  const locked = template?.status !== 'draft';

  const load = useCallback(async () => {
    const [t, c, p] = await Promise.all([api.template(templateId), api.catalogue(), api.templatePdf(templateId)]);
    const tpl = t.data.data;
    setTemplate(tpl);
    setFields((tpl.fields || []).map((f) => ({ ...f, _id: uid() })));
    setName(tpl.name);
    setCatalogue(c.data.data);
    setPdf(p.data);
    setDirty(false);
    setSeenPreview(false);
  }, [api, templateId]);

  useEffect(() => { load().catch(() => toast.error('Could not open the template')); }, [load]);

  const bindings = useMemo(() => new Map((catalogue?.bindings || []).map((b) => [b.bind, b])), [catalogue]);
  const pageH = template?.page?.height || 842;
  const pageW = template?.page?.width || 595;
  const sel = fields.find((f) => f._id === selected) || null;

  const update = (id, patch) => {
    setFields((fs) => fs.map((f) => (f._id === id ? { ...f, ...patch } : f)));
    setDirty(true);
    setSeenPreview(false);
  };
  const updateOption = (id, index, patch) => {
    setFields((fs) => fs.map((f) => (f._id === id ? { ...f, options: f.options.map((o, i) => (i === index ? { ...o, ...patch } : o)) } : f)));
    setDirty(true);
    setSeenPreview(false);
  };

  const addField = (kind) => {
    const centre = { x: round(pageW * 0.3), y: round(pageH * 0.5), w: round(pageW * 0.4), h: round(pageH * 0.03) };
    const f = kind === 'text'
      ? { _id: uid(), key: `text_${uid()}`, type: 'text', bind: 'player.fullName', label: 'Player name', rect: centre, font: 'poppins-600', size: Math.round(pageH * 0.017), minSize: Math.round(pageH * 0.009), align: 'left', case: 'title', color: DEFAULT_INK }
      : { _id: uid(), key: `choice_${uid()}`, type: 'choice', bind: 'entry.gender', label: 'Gender', mode: 'strike', multi: false, whenNoMatch: 'strike-all', thickness: 2, color: DEFAULT_INK,
        options: [
          { label: "Men's", value: 'Male', rect: { ...centre, w: round(pageW * 0.08) } },
          { label: "Women's", value: 'Female', rect: { ...centre, x: round(centre.x + pageW * 0.12), w: round(pageW * 0.1) } },
        ] };
    setFields((fs) => [...fs, f]);
    setSelected(f._id);
    setDirty(true);
    setSeenPreview(false);
  };

  const strip = (fs) => fs.map(({ _id, ...f }) => f);

  const save = async () => {
    setSaving(true);
    try {
      const res = await api.saveTemplate(templateId, { name, fields: strip(fields) });
      setTemplate(res.data.data);
      setDirty(false);
      toast.success('Template saved');
      onChanged?.();
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  const runPreview = async () => {
    setPreviewing(true);
    try {
      const res = await api.preview(templateId, { fields: strip(fields), longestName: 'Shriyash Ramchandra Venkatesh Deshmukh-Kulkarni' });
      const warnings = JSON.parse(decodeURIComponent(res.headers?.['x-certificate-warnings'] || '%5B%5D'));
      setPreview({ data: await res.data.arrayBuffer(), warnings, pages: ['Boy · Pole', 'Girl · Rope', 'Two apparatus', 'Longest name'] });
      setSeenPreview(true);
    } catch (e) {
      toast.error(await blobErrorMessage(e, 'Could not make the samples'));
    } finally {
      setPreviewing(false);
    }
  };

  const verify = async () => {
    try {
      if (dirty) await api.saveTemplate(templateId, { name, fields: strip(fields) });
      await api.verify(templateId);
      toast.success('Template verified. It can now be used for a competition.');
      setConfirmVerify(false);
      setPreview(null);
      await load();
      onChanged?.();
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not verify');
    }
  };

  const duplicate = async () => {
    try {
      const res = await api.duplicate(templateId);
      toast.success('Copy made. Edit it, then verify it.');
      onChanged?.(res.data.data._id);
    } catch (e) {
      toast.error(e?.response?.data?.error?.message || 'Could not copy');
    }
  };

  if (!template || !catalogue) return <Spinner label="Opening the template" />;

  const bindOptions = (kind) => (catalogue.bindings || []).filter((b) => b.kind === kind);
  const valuesFor = (bind) => bindings.get(bind)?.values || [];

  return (
    <div className="grid gap-4" data-testid="template-editor">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack}>Templates</Button>
        <Heading level={2} step="display-s" className="m-0">{template.name}</Heading>
        <StatusTag status={template.status === 'verified' ? 'success' : 'warning'}>{template.status === 'verified' ? 'Verified' : 'Draft'}</StatusTag>
        {template.detectedBy === 'text-layer' && <Tag>Fields found automatically</Tag>}
      </div>

      {locked ? (
        <Notice tone="info" title="Verified and locked">
          Meets use this template as it is. To change it, make a copy, edit and verify the copy.
          <div className="mt-2"><Button size="sm" icon={Copy} onClick={duplicate}>Duplicate &amp; edit</Button></div>
        </Notice>
      ) : (
        <Notice tone="info" title="Check every box">
          Drag a box onto the right place on the certificate; drag its corner to resize it. Then press
          <strong> Preview samples</strong>, check them, and <strong>Verify</strong>.
        </Notice>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Panel className="overflow-auto">
          {pdfError && <Notice tone="danger">{pdfError}</Notice>}
          {doc && (
            <PdfPage doc={doc} label={`Template ${template.name}`}>
              {({ scale }) => (
                <div className="absolute inset-0" onPointerDown={() => setSelected(null)}>
                  {fields.map((f) => (f.type === 'text' ? (
                    <Box
                      key={f._id}
                      testId={`field-${f.key}`}
                      rect={f.rect}
                      scale={scale}
                      pageH={pageH}
                      tone="text"
                      label={f.label || bindings.get(f.bind)?.label || f.bind}
                      selected={selected === f._id}
                      onSelect={() => setSelected(f._id)}
                      onMove={(rect) => !locked && update(f._id, { rect })}
                    />
                  ) : f.options.map((o, i) => (
                    <Box
                      key={`${f._id}-${i}`}
                      testId={`field-${f.key}-${i}`}
                      rect={o.rect}
                      scale={scale}
                      pageH={pageH}
                      tone="choice"
                      label={`= ${String(o.value).replace(' Mallakhamb', '')}`}
                      labelBelow={i % 2 === 1}
                      selected={selected === f._id}
                      onSelect={() => setSelected(f._id)}
                      onMove={(rect) => !locked && updateOption(f._id, i, { rect })}
                    />
                  ))))}
                </div>
              )}
            </PdfPage>
          )}
        </Panel>

        <div className="grid gap-4 content-start">
          <Panel className="grid gap-3">
            <Field label="Template name">
              <Input value={name} disabled={locked} onChange={(e) => { setName(e.target.value); setDirty(true); }} />
            </Field>
            {!locked && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="line" icon={Plus} onClick={() => addField('text')}>Text field</Button>
                <Button size="sm" variant="line" icon={Plus} onClick={() => addField('choice')}>Strike-through field</Button>
              </div>
            )}
            <ul className="grid gap-1 list-none m-0 p-0">
              {fields.map((f) => (
                <li key={f._id}>
                  <button
                    type="button"
                    className={`w-full text-left px-2 py-1.5 rounded-sm type-body-s ${selected === f._id ? 'bg-surface-2 font-semibold' : ''}`}
                    onClick={() => setSelected(f._id)}
                  >
                    {f.label || f.bind} <span className="text-fg-muted">· {f.type === 'text' ? 'text' : f.mode}</span>
                  </button>
                </li>
              ))}
              {!fields.length && <li className="type-caption text-fg-muted">No fields yet.</li>}
            </ul>
          </Panel>

          {sel && (
            <Panel className="grid gap-3" data-testid="field-settings">
              <Heading level={3} step="body" className="m-0">{sel.label || sel.bind}</Heading>
              <Field label="Prints">
                <Select
                  value={sel.bind}
                  disabled={locked}
                  onChange={(e) => {
                    const b = bindings.get(e.target.value);
                    const patch = { bind: e.target.value, label: b?.label || e.target.value };
                    if (sel.type === 'choice') {
                      patch.multi = !!b?.multi;
                      patch.options = sel.options.map((o, i) => ({ ...o, value: b?.values?.[i]?.value || b?.values?.[0]?.value }));
                    }
                    update(sel._id, patch);
                  }}
                >
                  {bindOptions(sel.type).map((b) => <option key={b.bind} value={b.bind}>{b.label}</option>)}
                </Select>
              </Field>
              {sel.type === 'text' ? (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Font">
                      <Select value={sel.font} disabled={locked} onChange={(e) => update(sel._id, { font: e.target.value })}>
                        {catalogue.fonts.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                      </Select>
                    </Field>
                    <Field label="Colour">
                      <Input type="color" value={sel.color} disabled={locked} onChange={(e) => update(sel._id, { color: e.target.value.toUpperCase() })} />
                    </Field>
                    <Field label="Size (pt)">
                      <Input numeric value={String(sel.size)} disabled={locked} onChange={(e) => update(sel._id, { size: Number(e.target.value.replace(/[^\d.]/g, '')) || 0 })} />
                    </Field>
                    <Field label="Smallest (pt)" help="Long names shrink down to this">
                      <Input numeric value={String(sel.minSize)} disabled={locked} onChange={(e) => update(sel._id, { minSize: Number(e.target.value.replace(/[^\d.]/g, '')) || 0 })} />
                    </Field>
                    <Field label="Align">
                      <Select value={sel.align} disabled={locked} onChange={(e) => update(sel._id, { align: e.target.value })}>
                        <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option>
                      </Select>
                    </Field>
                    <Field label="Letters">
                      <Select value={sel.case} disabled={locked} onChange={(e) => update(sel._id, { case: e.target.value })}>
                        <option value="title">Arya Patil</option><option value="upper">ARYA PATIL</option><option value="as-is">As entered</option>
                      </Select>
                    </Field>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Mark">
                      <Select value={sel.mode} disabled={locked} onChange={(e) => update(sel._id, { mode: e.target.value })}>
                        <option value="strike">Strike the others</option>
                        <option value="circle">Circle the right one</option>
                        <option value="tick">Tick the right one</option>
                      </Select>
                    </Field>
                    <Field label="Colour">
                      <Input type="color" value={sel.color} disabled={locked} onChange={(e) => update(sel._id, { color: e.target.value.toUpperCase() })} />
                    </Field>
                    <Field label="Line (pt)">
                      <Input numeric value={String(sel.thickness)} disabled={locked} onChange={(e) => update(sel._id, { thickness: Number(e.target.value.replace(/[^\d.]/g, '')) || 0 })} />
                    </Field>
                    <Field label="None apply" help="e.g. a Hanging-only player on a Pole / Rope certificate">
                      <Select value={sel.whenNoMatch} disabled={locked} onChange={(e) => update(sel._id, { whenNoMatch: e.target.value })}>
                        <option value="strike-all">Strike all</option>
                        <option value="leave">Leave as printed</option>
                      </Select>
                    </Field>
                  </div>
                  <div className="grid gap-2">
                    <p className="type-caption text-fg-muted m-0">Words on the certificate and what each one means:</p>
                    {sel.options.map((o, i) => (
                      <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
                        <Field label="Word">
                          <Input value={o.label} disabled={locked} onChange={(e) => updateOption(sel._id, i, { label: e.target.value })} />
                        </Field>
                        <Field label="Means">
                          <Select value={o.value} disabled={locked} onChange={(e) => updateOption(sel._id, i, { value: e.target.value })}>
                            {valuesFor(sel.bind).map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
                          </Select>
                        </Field>
                        {!locked && (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={Trash2}
                            aria-label={`Remove ${o.label}`}
                            onClick={() => update(sel._id, { options: sel.options.filter((_, j) => j !== i) })}
                          />
                        )}
                      </div>
                    ))}
                    {!locked && (
                      <Button
                        size="sm"
                        variant="line"
                        icon={Plus}
                        onClick={() => {
                          const last = sel.options[sel.options.length - 1]?.rect || { x: pageW * 0.4, y: pageH * 0.5, w: pageW * 0.08, h: pageH * 0.015 };
                          const v = valuesFor(sel.bind).find((x) => !sel.options.some((o) => o.value === x.value)) || valuesFor(sel.bind)[0];
                          update(sel._id, { options: [...sel.options, { label: v?.label || 'Option', value: v?.value, rect: { ...last, x: round(last.x + last.w + 20) } }] });
                        }}
                      >
                        Add word
                      </Button>
                    )}
                  </div>
                </>
              )}
              {!locked && (
                <Button size="sm" variant="danger" icon={Trash2} onClick={() => { setFields((fs) => fs.filter((f) => f._id !== sel._id)); setSelected(null); setDirty(true); }}>
                  Delete field
                </Button>
              )}
            </Panel>
          )}

          <Panel className="grid gap-2">
            {!locked && <Button icon={Save} loading={saving} disabled={!dirty} onClick={save}>Save</Button>}
            <Button variant="line" icon={Eye} loading={previewing} onClick={runPreview}>Preview samples</Button>
            {!locked && (
              <Button icon={BadgeCheck} disabled={!seenPreview} onClick={() => setConfirmVerify(true)} title={seenPreview ? undefined : 'Preview the samples first'}>
                Verify
              </Button>
            )}
            {!locked && !seenPreview && <p className="type-caption text-fg-muted m-0">Preview the samples before verifying.</p>}
          </Panel>
        </div>
      </div>

      <Dialog open={!!preview} onClose={() => setPreview(null)} title="Sample certificates" wide>
        {preview?.warnings?.length > 0 && (
          <Notice tone="warning" title="Check these">
            <ul className="m-0 pl-4">{[...new Set(preview.warnings)].map((w) => <li key={w}>{w}</li>)}</ul>
          </Notice>
        )}
        <div className="grid gap-6 mt-3">
          {preview && previewDoc && Array.from({ length: previewDoc.numPages }, (_, i) => (
            <figure key={i} className="m-0 grid gap-1">
              <figcaption className="type-caption text-fg-muted">{preview?.pages?.[i] || `Sample ${i + 1}`}</figcaption>
              <PdfPage doc={previewDoc} pageNumber={i + 1} label={`Sample certificate ${i + 1}`} />
            </figure>
          ))}
        </div>
        {!locked && (
          <div className="flex flex-wrap gap-2 mt-4">
            <Button icon={BadgeCheck} onClick={() => { setPreview(null); setConfirmVerify(true); }}>These look right, verify</Button>
            <Button variant="line" onClick={() => setPreview(null)}>Keep editing</Button>
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={confirmVerify}
        onClose={() => setConfirmVerify(false)}
        onConfirm={verify}
        title="Verify this template?"
        confirmText="Verify"
      >
        The template locks and can be used for competitions. Certificates are printed exactly like the samples you checked.
      </ConfirmDialog>
    </div>
  );
}

TemplateEditor.propTypes = {
  api: PropTypes.object.isRequired,
  templateId: PropTypes.string.isRequired,
  onBack: PropTypes.func.isRequired,
  onChanged: PropTypes.func,
};
