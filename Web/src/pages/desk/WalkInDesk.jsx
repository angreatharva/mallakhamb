import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { FileDown, FileSpreadsheet, RotateCcw, Trash2, Upload } from 'lucide-react';
import { deskAPI } from '@/services/user/desk.api';
import { useCompetition } from '@/contexts/CompetitionContext';
import { logger } from '@/infrastructure/logger';
import {
  Button, ConfirmDialog, EmptyState, Heading, Notice, Panel, SearchSelect, Spinner, StatusTag,
} from '@/components/ui';
import DeskCoachStep from './DeskCoachStep';
import DeskExcelImport from './DeskExcelImport';
import DeskFormStep from './DeskFormStep';
import DeskPayStep from './DeskPayStep';
import DeskSlip from './DeskSlip';
import DeskTeamStatusStep from './DeskTeamStatusStep';
import { errorText, saveBlob } from './deskShared';

const STEPS = ['Competition', 'Coach & team', 'Team status', 'Players', 'Payment', 'Slip'];

const stepOf = (draft, locked) => {
  if (locked) return 2;
  if (!draft) return 1;
  if (draft.status === 'paid') return 5;
  if (draft.status === 'submitted') return 4;
  return 3;
};

/**
 * The walk-in desk (Admin and Super Admin): a coach arrives on competition day
 * with a filled paper form, and leaves registered, entered and paid, holding
 * a slip of Player IDs. See Server/src/services/walk-in/walk-in.service.js.
 */
const WalkInDesk = () => {
  const { currentCompetition } = useCompetition();
  const [meets, setMeets] = useState(null);
  const [ocr, setOcr] = useState(null);
  const [meetId, setMeetId] = useState('');
  const [drafts, setDrafts] = useState([]);
  const [draft, setDraft] = useState(null);
  const [opening, setOpening] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [coachKey, setCoachKey] = useState(0);
  // A coach whose team is already submitted here: the unlock card (step 3).
  const [locked, setLocked] = useState(null);
  // An Excel file chosen on the coach step, imported once the form opens.
  const [excelFile, setExcelFile] = useState(null);
  const [templating, setTemplating] = useState(false);
  // "Import teams from Excel": the sheet, the admin's answers, its preview and
  // the import's result — kept here so the teams list survives opening a form.
  const [bulk, setBulk] = useState(null);
  const bulkInput = useRef(null);

  useEffect(() => {
    deskAPI.openMeets()
      .then((res) => {
        const list = res.data?.data || [];
        setMeets(list);
        const preferred = list.find((m) => String(m._id) === String(currentCompetition?._id)) || (list.length === 1 ? list[0] : null);
        if (preferred) setMeetId(String(preferred._id));
      })
      .catch((error) => { setMeets([]); toast.error(errorText(error, 'Could not load competitions')); });
    deskAPI.ocrStatus().then((res) => setOcr(res.data?.data)).catch(() => setOcr({ enabled: false, healthy: false }));
  }, [currentCompetition?._id]);

  const loadDrafts = useCallback(() => {
    if (!meetId) { setDrafts([]); return; }
    deskAPI.listDrafts(meetId)
      .then((res) => setDrafts(res.data?.data || []))
      .catch((error) => logger.warn('Could not list walk-in drafts', { message: error?.message }));
  }, [meetId]);
  useEffect(loadDrafts, [loadDrafts]);

  const meet = meets?.find((m) => String(m._id) === meetId) || null;

  const printForm = async () => {
    setPrinting(true);
    try {
      const res = await deskAPI.formPdf();
      saveBlob(res.data, 'mallakhamb-walk-in-form.pdf');
    } catch (error) {
      toast.error(errorText(error, 'Could not make the form'));
    } finally {
      setPrinting(false);
    }
  };

  const excelTemplate = async () => {
    setTemplating(true);
    try {
      const res = await deskAPI.excelTemplate();
      saveBlob(res.data, 'mallakhamb-walk-in-template.xlsx');
    } catch (error) {
      toast.error(errorText(error, 'Could not make the Excel template'));
    } finally {
      setTemplating(false);
    }
  };

  const onBulkFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) { setDraft(null); setLocked(null); setBulk({ file, choices: {} }); }
  };

  /** After unlocking a team from the sheet: add its rows, then open its form. */
  const unlockedFromSheet = async () => {
    const team = bulk.unlocking;
    setOpening(true);
    try {
      const res = await deskAPI.startExcel(meetId, bulk.file, { choices: bulk.choices, team: team.key });
      const done = res.data?.data?.teams?.[0];
      setBulk((b) => ({ ...b, unlocking: null, result: { teams: b.result.teams.map((t) => (t.key === done.key ? done : t)) } }));
      setLocked(null);
      if (done?.draftId) setDraft((await deskAPI.getDraft(done.draftId)).data?.data);
      else toast.error(done?.reason || 'Could not add the team’s players');
    } catch (error) {
      toast.error(errorText(error, 'Could not add the team’s players'));
    } finally {
      setOpening(false);
    }
  };

  const openFor = async (coach) => {
    setOpening(true);
    try {
      const res = await deskAPI.openDraft({ competitionId: meetId, coachId: coach._id });
      setLocked(null);
      setDraft(res.data?.data);
    } catch (error) {
      if (error?.response?.data?.error?.details?.reason === 'TEAM_SUBMITTED') {
        setLocked(coach);
        return;
      }
      toast.error(errorText(error, 'Could not start the form'));
    } finally {
      setOpening(false);
    }
  };

  const resume = async (id) => {
    try {
      setDraft((await deskAPI.getDraft(id)).data?.data);
    } catch (error) {
      toast.error(errorText(error, 'Could not open that form'));
    }
  };

  const discard = async () => {
    await deskAPI.cancelDraft(draft._id);
    toast.success('Form discarded');
    finish();
  };

  const finish = () => {
    // From a sheet: back to its list of teams.
    if (bulk?.result) {
      setDraft(null);
      setLocked(null);
      setBulk((b) => ({ ...b, result: { ...b.result } }));
      loadDrafts();
      return;
    }
    setDraft(null);
    setLocked(null);
    setExcelFile(null);
    setCoachKey((k) => k + 1);
    loadDrafts();
  };

  const step = stepOf(draft, locked);

  if (meets === null) return <div className="py-16 flex justify-center"><Spinner label="Loading the desk" /></div>;

  return (
    <div className="grid gap-6">
      <div className="grid gap-2">
        <Heading level={2} step="display-m">Walk-in desk</Heading>
        <ol className="flex flex-wrap gap-2 m-0 p-0 list-none" aria-label="Steps">
          {STEPS.map((label, i) => (
            <li key={label}>
              <StatusTag status={i < step ? 'success' : i === step ? 'info' : 'warning'}>
                {i + 1}. {label}
              </StatusTag>
            </li>
          ))}
        </ol>
      </div>

      {meets.length === 0 ? (
        <EmptyState tag="No competition is taking entries">
          The desk lists competitions whose registration window is open today
          {currentCompetition ? '' : ' and that you are assigned to'}.
        </EmptyState>
      ) : (
        <Panel className="grid gap-4 p-5">
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <SearchSelect
              label="Competition"
              value={meetId}
              disabled={Boolean(draft)}
              onChange={(v) => { setMeetId(v); setDraft(null); setLocked(null); setBulk(null); }}
              placeholder="Choose a competition"
              options={meets.map((m) => ({ value: String(m._id), label: `${m.name}${m.isLate ? ' · late fee' : ''}` }))}
            />
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button variant="line" icon={FileDown} loading={printing} onClick={printForm}>Print blank form</Button>
              <Button variant="line" icon={FileSpreadsheet} loading={templating} onClick={excelTemplate}>Excel template</Button>
              <Button variant="line" icon={Upload} disabled={!meetId || Boolean(draft)} onClick={() => bulkInput.current?.click()}>Import teams from Excel</Button>
              <input ref={bulkInput} type="file" className="sr-only" tabIndex={-1} aria-hidden="true" data-testid="bulk-excel-input"
                accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={onBulkFile} />
            </div>
          </div>
          {meet && (
            <p className="type-caption text-fg-muted m-0">
              Fee ₹{meet.playerFee} per player{meet.isLate ? ` + ₹${meet.lateFeePerPlayer} late fee` : ''}
              {' · '}ages on 31 Dec {meet.ageCutoffYear}
              {meet.maxTeamSize ? ` · up to ${meet.maxTeamSize} per age group` : ''}
            </p>
          )}
          {!draft && drafts.length > 0 && (
            <div className="grid gap-2">
              <p className="ui-field__label type-tag m-0">Unfinished forms</p>
              <ul className="grid gap-2 m-0 p-0 list-none">
                {drafts.map((d) => (
                  <li key={d._id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="type-body-s">
                      {d.team?.name || 'Team'} · {d.coach?.name} · {d.rows} player{d.rows === 1 ? '' : 's'}
                      {d.status === 'submitted' ? ' · awaiting payment' : ''}
                    </span>
                    <Button size="sm" variant="line" icon={RotateCcw} onClick={() => resume(d._id)}>Resume</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      )}

      {meetId && !draft && !locked && bulk && (
        <DeskExcelImport
          competitionId={meetId}
          bulk={bulk}
          onBulk={setBulk}
          onOpen={resume}
          onUnlock={(team) => { setBulk((b) => ({ ...b, unlocking: team })); setLocked(team.coach); }}
          onClose={() => { setBulk(null); loadDrafts(); }}
        />
      )}

      {meetId && !draft && !locked && !bulk && (
        opening
          ? <div className="py-8 flex justify-center"><Spinner label="Starting the form" /></div>
          : <DeskCoachStep key={coachKey} onReady={openFor} onExcel={setExcelFile} />
      )}

      {meetId && !draft && locked && (
        <DeskTeamStatusStep competitionId={meetId} coach={locked} onUnlocked={bulk?.unlocking ? unlockedFromSheet : openFor}
          onBack={() => { setBulk((b) => (b ? { ...b, unlocking: null } : b)); finish(); }} />
      )}

      {draft && (
        <Notice tone="info" title={`${draft.team?.name} · ${draft.coach?.name}`}>
          {draft.competition?.name}
          {draft.status === 'draft' && !draft.rows.some((r) => r.player) && (
            <Button size="sm" variant="ghost" icon={Trash2} className="ml-2" onClick={() => setDiscarding(true)}>Discard this form</Button>
          )}
        </Notice>
      )}

      {draft?.status === 'draft' && (
        <DeskFormStep draft={draft} ocr={ocr} onDraft={setDraft} excelFile={excelFile} onExcelUsed={() => setExcelFile(null)} />
      )}
      {draft?.status === 'submitted' && <DeskPayStep draft={draft} onDraft={setDraft} />}
      {draft?.status === 'paid' && <DeskSlip draftId={String(draft._id)} onDone={finish} doneLabel={bulk?.result ? 'Back to the teams' : 'Next coach'} />}
      {draft && bulk?.result && draft.status !== 'paid' && (
        <div><Button variant="ghost" onClick={finish}>Back to the teams from {bulk.file.name}</Button></div>
      )}

      <ConfirmDialog open={discarding} onClose={() => setDiscarding(false)} onConfirm={discard}
        title="Discard this form?" confirmText="Discard" tone="danger">
        What was read from the photos is thrown away. The coach and team stay registered.
      </ConfirmDialog>
    </div>
  );
};

export default WalkInDesk;
