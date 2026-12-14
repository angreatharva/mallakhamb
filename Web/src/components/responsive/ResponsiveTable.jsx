import { Lock, LockOpen } from 'lucide-react';
import { useResponsive } from '../../hooks/useResponsive';
import { ResponsiveContainer } from './ResponsiveContainer';
import { DATA_COLORS, FG, alpha } from '../../styles/tokens';
import { calculateAverageMarks, calculateFinalScore, panelMarksComplete } from '../../utils/scoring/copRules';

// ─── Shared token shortcuts ───────────────────────────────────────────────────
const surface  = 'rgb(var(--surface))';
const elevated = 'rgb(var(--surface-raised))';   // #161616
const border   = 'var(--line)';
const borderMid = 'var(--line-strong)';
const textPrimary   = 'var(--fg)';
const textSecondary = 'var(--fg-secondary)';
const textMuted     = 'var(--fg-muted)';

// ─── Shared input style ───────────────────────────────────────────────────────
/*
 * `fluid` fills the cell instead of claiming a fixed 80px.
 *
 * The scoring sheet's desktop table divides the width it HAS between its
 * columns (see the `tableLayout: fixed` note there), so a cell can be narrower
 * than 80px — and an input that insists on 80 would spill out of it. The
 * mobile cards are a label-and-field row with room to spare, and keep the
 * fixed width so the fields line up down the card.
 *
 * Font: the cards' fields are 16px on a touch screen (`CARD_FIELD_CLASS`), so
 * iOS does not zoom on focus. The table's stay 13px — at 768 a 16px "0.00"
 * does not fit the cell it is divided into and is clipped, and a mark you
 * cannot read is worse than a zoom. iPadOS does not zoom on focus, and an
 * iPhone gets the cards.
 */
const CARD_FIELD_CLASS = 'text-base mouse:text-[13px]';
const inputStyle = (locked, fluid = false) => ({
  background: locked ? 'rgb(var(--ink) / 0.04)' : 'rgb(var(--ink) / 0.06)',
  border: `1px solid ${locked ? border : borderMid}`,
  borderRadius: 'var(--radius-control)',
  color: locked ? textSecondary : textPrimary,
  padding: fluid ? '6px 8px' : '6px 10px',
  fontSize: fluid ? 13 : undefined,
  outline: 'none',
  width: fluid ? '100%' : 80,
  minWidth: fluid ? 0 : undefined,
  boxSizing: 'border-box',
  cursor: locked ? 'not-allowed' : 'text',
  transition: 'border-color 0.15s',
});

// ─── Pill badge ───────────────────────────────────────────────────────────────
const Pill = ({ children, color }) => (
  <span style={{
    background: `${alpha(color, 0x22)}`,
    color,
    border: `1px solid ${alpha(color, 0x44)}`,
    borderRadius: 'var(--radius-control)',
    padding: '2px 10px',
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: '0.03em',
  }}>
    {children}
  </span>
);

// ─── Empty state ──────────────────────────────────────────────────────────────
const EmptyState = ({ message = 'No data available' }) => (
  <div style={{ textAlign: 'center', padding: '40px 16px', color: textMuted, fontSize: 14 }}>
    {message}
  </div>
);

// ─── ResponsiveTable ─────────────────────────────────────────────────────────
export const ResponsiveTable = ({
  columns = [],
  data = [],
  type = 'data',
  renderMobileCard = null,
  className = '',
  mobileConfig = {},
  onRowClick = null,
  ...props
}) => {
  const { isMobile } = useResponsive();

  const defaultMobileCardRenderer = (item, index) => (
    <div
      key={index}
      onClick={() => onRowClick?.(item)}
      style={{
        background: elevated,
        border: `1px solid ${border}`,
        borderRadius: 'var(--radius-panel)',
        padding: '14px 16px',
        cursor: onRowClick ? 'pointer' : 'default',
        transition: 'border-color 0.15s, box-shadow 0.15s',
      }}
      onMouseEnter={e => { if (onRowClick) { e.currentTarget.style.borderColor = `${alpha('rgb(var(--accent))', 0x44)}`; }}}
      onMouseLeave={e => { e.currentTarget.style.borderColor = border; e.currentTarget.style.boxShadow = 'none'; }}
    >
      {columns.map((col, ci) => {
        if (col.hideOnMobile) return null;
        const value = col.accessor ? item[col.accessor] : col.render ? col.render(item) : '';
        return (
          <div key={ci} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: ci < columns.length - 1 ? 10 : 0 }}>
            <span style={{ fontSize: 12, color: textSecondary, flexShrink: 0, marginRight: 12 }}>{col.header}</span>
            <span style={{ fontSize: 13, color: textPrimary, textAlign: 'right' }}>{value}</span>
          </div>
        );
      })}
    </div>
  );

  if (isMobile) {
    const cardRenderer = renderMobileCard || defaultMobileCardRenderer;
    return (
      <ResponsiveContainer className={className} {...props}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {data.length === 0 ? <EmptyState /> : data.map((item, i) => cardRenderer(item, i))}
        </div>
      </ResponsiveContainer>
    );
  }

  return (
    <ResponsiveContainer className={className} {...props}>
      <div style={{ overflowX: 'auto', borderRadius: 'var(--radius-panel)', border: `1px solid ${border}` }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ background: elevated }}>
              {columns.map((col, i) => (
                <th key={i} scope="col" style={{
                  padding: '12px 16px',
                  textAlign: 'left',
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  color: textSecondary,
                  borderBottom: `1px solid ${border}`,
                  whiteSpace: 'nowrap',
                }} className={col.className || ''}>
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.length === 0
              ? <tr><td colSpan={columns.length}><EmptyState /></td></tr>
              : data.map((item, ri) => (
                <tr key={ri}
                  onClick={() => onRowClick?.(item)}
                  style={{
                    background: ri % 2 === 0 ? surface : 'rgb(var(--ink) / 0.015)',
                    cursor: onRowClick ? 'pointer' : 'default',
                    transition: 'background 0.12s',
                    borderBottom: `1px solid ${border}`,
                  }}
                  onMouseEnter={e => { e.currentTarget.style.background = `${alpha('rgb(var(--accent))', 0x0A)}`; }}
                  onMouseLeave={e => { e.currentTarget.style.background = ri % 2 === 0 ? surface : 'rgb(var(--ink) / 0.015)'; }}
                >
                  {columns.map((col, ci) => (
                    <td key={ci} style={{ padding: '13px 16px', fontSize: 13, color: textPrimary, whiteSpace: 'nowrap' }} className={col.cellClassName || ''}>
                      {col.accessor ? item[col.accessor] : col.render ? col.render(item) : ''}
                    </td>
                  ))}
                </tr>
              ))
            }
          </tbody>
        </table>
      </div>
    </ResponsiveContainer>
  );
};

// ─── ScoreInputCell ───────────────────────────────────────────────────────────
//
// A mark cell (type "number") is a plain TEXT field that only accepts a
// decimal number — never a native `type="number"` input. Those carry spinner
// arrows, and the mouse wheel over a focused one changes the value: a scorer
// scrolling the sheet was silently altering marks. Digits and one point only
// ("," is read as "."), with leading zeros dropped ("03" → "3", "0.5" stays).
// Values stay strings, as the sheet has always stored them.
const toMarkText = (raw) => {
  const text = String(raw).replace(/,/g, '.');
  if (!/^\d*\.?\d*$/.test(text)) return null;
  return text.replace(/^0+(?=\d)/, '');
};

const ScoreInputCell = ({ value = '', onChange, isLocked, placeholder, type = 'number', fluid = false, label }) => (
  <input
    aria-label={label}
    type="text"
    inputMode={type === 'number' ? 'decimal' : undefined}
    autoComplete="off"
    value={value ?? ''}
    onChange={e => {
      if (type !== 'number') { onChange(e.target.value); return; }
      const text = toMarkText(e.target.value);
      if (text !== null) onChange(text);
    }}
    disabled={isLocked}
    placeholder={placeholder}
    className={fluid ? undefined : CARD_FIELD_CLASS}
    style={inputStyle(isLocked, fluid)}
    onFocus={e => { if (!isLocked) e.target.style.borderColor = `${alpha('rgb(var(--accent))', 0x80)}`; }}
    onBlur={e => { e.target.style.borderColor = isLocked ? border : borderMid; }}
  />
);

// ─── TimeLockButton ───────────────────────────────────────────────────────────
//
// The Scorer's per-athlete lock on a recorded time. Locked, the Time field is
// read-only and nothing — a Time Keeper's late stopwatch, a reload after
// another device saved — can replace the time the Scorer accepted.
const TimeLockButton = ({ locked, name, onToggle, disabled }) => {
  const Icon = locked ? Lock : LockOpen;
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={disabled}
      aria-pressed={locked}
      aria-label={locked ? `Unlock time for ${name}` : `Lock time for ${name}`}
      title={locked ? 'Time locked — tap to unlock' : 'Lock this time'}
      className="tap-safe disabled:opacity-40 disabled:cursor-not-allowed"
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
        minHeight: 32, padding: '4px 8px', borderRadius: 'var(--radius-control)',
        fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap',
        border: `1px solid ${locked ? 'rgb(var(--success-fg) / 0.45)' : borderMid}`,
        background: locked ? 'rgb(var(--success-fg) / 0.12)' : 'transparent',
        color: locked ? FG.success : textSecondary,
      }}
    >
      <Icon aria-hidden="true" style={{ width: 13, height: 13 }} />
      {locked ? 'Locked' : 'Lock'}
    </button>
  );
};

/*
 * "Mark Absent" for one athlete on the Scorer's sheet (user rule 2026-11-16:
 * the Scorer, like the Senior Judge, can mark an athlete who did not perform).
 * The caller confirms and saves; an athlete already absent shows a tag instead.
 */
const AbsentButton = ({ name, absent, onMark, disabled }) => (absent ? (
  <span data-testid="absent-tag" style={{
    display: 'inline-flex', alignItems: 'center', minHeight: 24, padding: '2px 8px', marginTop: 6,
    borderRadius: 'var(--radius-control)', fontSize: 11, fontWeight: 700,
    border: '1px solid rgb(var(--danger-fg) / 0.45)', color: 'rgb(var(--danger-fg))',
  }}>
    Absent
  </span>
) : (
  <button
    type="button"
    onClick={onMark}
    disabled={disabled}
    aria-label={`Mark ${name} absent`}
    className="tap-safe disabled:opacity-40 disabled:cursor-not-allowed"
    style={{
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minHeight: 32,
      padding: '4px 8px', marginTop: 6, borderRadius: 'var(--radius-control)', fontSize: 11, fontWeight: 700,
      whiteSpace: 'nowrap', border: '1px solid rgb(var(--danger-fg) / 0.45)',
      background: 'rgb(var(--danger-fg) / 0.08)', color: 'rgb(var(--danger-fg))',
    }}
  >
    Mark Absent
  </button>
));

// ─── ResponsiveScoringTable ───────────────────────────────────────────────────
//
// `editableFields` (optional): the only fields this viewer may type in. The
// Scorer passes ['time'] — judges' marks reach the sheet from their own slips
// and are view-only there. Left out (the admin sheet), every field is open.
//
// `lockedRows` / `onToggleRowLock` (optional): per-athlete time lock, see
// TimeLockButton. Without `onToggleRowLock` no lock button is drawn.
// `pausedRows` (optional): { [rowId]: { pauses, pausedSeconds } } — the Time
// Keeper paused the stopwatch on that athlete; an amber tag under the time.
// `onMarkAbsent(player)` (optional): a "Mark Absent" button under each
// athlete's name (the Scorer's sheet); `canMarkAbsent(player)` may hide it per
// row. An athlete whose score row is absent shows an "Absent" tag.
export const ResponsiveScoringTable = ({
  players = [],
  scores = {},
  judges = [],
  panelSize: seatedPanelSize,
  onScoreChange,
  isLocked = false,
  editableFields,
  lockedRows,
  onToggleRowLock,
  pausedRows,
  onMarkAbsent,
  canMarkAbsent,
  className = '',
  ...props
}) => {
  /** Amber tag: the Time Keeper paused the stopwatch on this athlete. */
  const pauseTag = (player) => {
    const p = pausedRows?.[player.id];
    if (!p?.pauses) return null;
    return (
      <span data-testid="time-paused" title="The Time Keeper paused the stopwatch during this routine"
        style={{ fontSize: 11, fontWeight: 700, color: FG.warning, background: alpha(FG.warning, 0x22), padding: '2px 6px', borderRadius: 4, whiteSpace: 'nowrap', textAlign: 'center' }}>
        Paused ×{p.pauses}{p.pausedSeconds > 0 ? ` · ${p.pausedSeconds} s` : ''}
      </span>
    );
  };

  /** Is this cell read-only for this viewer? */
  const cellLocked = (playerId, field) => (
    isLocked
    || (Array.isArray(editableFields) && !editableFields.includes(field))
    // A locked athlete: the time and the Other Deduction the Scorer accepted.
    || ((field === 'time' || field === 'otherDeduction') && !!lockedRows?.[playerId])
  );
  const lockButton = (player) => (onToggleRowLock ? (
    <TimeLockButton
      locked={!!lockedRows?.[player.id]}
      name={player.name}
      onToggle={() => onToggleRowLock(player.id)}
      disabled={isLocked}
    />
  ) : null);
  const absentAction = (player) => {
    const absent = Boolean(scores[player.id]?.isAbsent);
    if (!onMarkAbsent && !absent) return null;
    if (!absent && canMarkAbsent && !canMarkAbsent(player)) return null;
    return (
      <AbsentButton name={player.name} absent={absent} disabled={isLocked}
        onMark={() => onMarkAbsent?.(player)} />
    );
  };
  /*
   * Cards below 1024, the table from 1024 up. Measured (e2e/responsive-score-
   * sheet.spec.js): at 768 the eleven divided columns leave every field too
   * narrow for a "10.00" mark or a "00:00" time, so all 48 were clipped; at
   * 1024 and wider, none are. The cards carry every field of every seat — no
   * column is dropped (§15.1) — at 16px on a touch screen.
   */
  const { isMobile, isTablet } = useResponsive();
  const useCards = isMobile || isTablet;

  const fieldMap = {
    'Senior Judge': 'seniorJudge',
    'Judge 1': 'judge1',
    'Judge 2': 'judge2',
    'Judge 3': 'judge3',
    'Judge 4': 'judge4',
  };

  /*
   * A seat may name the cell it reads. `mirrorChiefSeat` (utils/scoring/
   * judgePanel) uses that to point the Sr. Judge's copy in the vacant Judge 4
   * column back at the Sr. Judge's own cell, so the two can never disagree.
   */
  const fieldOf = (judge) => judge?.scoreField || fieldMap[judge?.judgeType] || 'seniorJudge';

  /*
   * The seated panel decides which rule applies, so it is passed in rather
   * than inferred from how many marks have been typed. Without it a 5-judge
   * sheet with three marks entered reads as a 3-judge panel — simple average,
   * no tolerance — and the numbers on screen change as the fourth and fifth
   * arrive.
   *
   * COLUMNS ARE NOT SEATS once a 4-judge panel is drawn with the Chief's copy
   * in it: five columns, four judges. Callers that mirror pass the seated size
   * explicitly; `judges.length` is still the answer for everyone else.
   */
  const panelSize = seatedPanelSize || judges.length || undefined;
  // Until every seated judge has marked there is no average to show: the
  // server stores none either (see panelMarksComplete).
  // An absent athlete (every mark 0) is complete: average and final read 0.00.
  const marksIn = (playerId) => Boolean(scores[playerId]?.isAbsent) || panelMarksComplete(scores[playerId] || {}, panelSize);
  const WAITING = '—';

  if (useCards) {
    return (
      <ResponsiveContainer className={className} {...props}>
        {/* One card per athlete on a phone; two side by side on a tablet. */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
          {players.map(player => (
            <div key={player.id} style={{ background: elevated, border: `1px solid ${border}`, borderRadius: 'var(--radius-panel)', padding: 16 }}>
              {/* Header */}
              <div style={{ borderBottom: `1px solid ${border}`, paddingBottom: 12, marginBottom: 14 }}>
                <p style={{ fontWeight: 700, color: textPrimary, fontSize: 15 }}>{player.name}</p>
                {player.teamName && <p style={{ fontSize: 12, color: textSecondary, marginTop: 2 }}>{player.teamName}</p>}
                {absentAction(player)}
              </div>

              {/* Time */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <label style={{ fontSize: 12, color: textSecondary }}>
                  Time <span className="text-danger-fg">*</span>
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ScoreInputCell
                    value={scores[player.id]?.time}
                    onChange={val => onScoreChange(player.id, 'time', val)}
                    label={`${player.name}, Time`}
                    isLocked={cellLocked(player.id, 'time')}
                    placeholder="00:00"
                    type="text"
                  />
                  {lockButton(player)}
                  {pauseTag(player)}
                </div>
              </div>

              {/* Judge scores */}
              <p style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: textMuted, marginBottom: 8 }}>Judge Scores</p>
              {judges.map(judge => {
                const field = fieldOf(judge);
                return (
                  <div key={judge._id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <div>
                      <label style={{ fontSize: 12, color: textSecondary, display: 'block' }}>{judge.judgeType}</label>
                      {judge.name && <span style={{ fontSize: 10, color: 'rgb(var(--accent-fg))', opacity: 0.85 }}>{judge.name}</span>}
                      {judge.isChiefCopy && (
                        <span style={{ fontSize: 10, color: textMuted, display: 'block' }}>Senior Judge&rsquo;s mark</span>
                      )}
                    </div>
                    <ScoreInputCell
                      value={scores[player.id]?.[field]}
                      onChange={val => onScoreChange(player.id, field, val)}
                      label={`${player.name}, ${judge.judgeType}`}
                      // The copy is typed once, in the Sr. Judge's own cell.
                      isLocked={cellLocked(player.id, field) || !!judge.isChiefCopy}
                      placeholder="0.0"
                      type="number"
                    />
                  </div>
                );
              })}

              {/* Calculated */}
              <div style={{ borderTop: `1px solid ${border}`, paddingTop: 12, marginTop: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: textSecondary }}>Average</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {!marksIn(player.id) ? (
                      <span style={{ fontSize: 12, color: textMuted }} data-testid="waiting-for-marks">{WAITING} Waiting for marks</span>
                    ) : (() => {
                      const result = calculateAverageMarks(scores[player.id] || {}, panelSize);
                      return (
                        <>
                          {result.baseScoreApplied && (
                            <span style={{ fontSize: 10, background: `${alpha(FG.warning, 0x22)}`, color: FG.warning, padding: '2px 6px', borderRadius: 4, fontWeight: 600 }}>
                              Base Score Applied (±{result.tolerance.toFixed(2)})
                            </span>
                          )}
                          <span style={{ fontSize: 13, fontWeight: 600, color: FG.info }}>{result.average.toFixed(2)}</span>
                        </>
                      );
                    })()}
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <label style={{ fontSize: 12, color: textSecondary }}>Deduction</label>
                  <ScoreInputCell
                    value={scores[player.id]?.deduction}
                    onChange={val => onScoreChange(player.id, 'deduction', val)}
                    label={`${player.name}, Time deduction`}
                    isLocked={cellLocked(player.id, 'deduction')}
                    placeholder="0.0"
                    type="number"
                  />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <label style={{ fontSize: 12, color: textSecondary }}>Other Deduction</label>
                  <ScoreInputCell
                    value={scores[player.id]?.otherDeduction}
                    onChange={val => onScoreChange(player.id, 'otherDeduction', val)}
                    label={`${player.name}, Other deduction`}
                    isLocked={cellLocked(player.id, 'otherDeduction')}
                    placeholder="0.0"
                    type="number"
                  />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 10, borderTop: `1px solid ${border}` }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: textPrimary }}>Final Score</span>
                  <span style={{ fontSize: 18, fontWeight: 800, color: FG.success }}>{marksIn(player.id) ? calculateFinalScore(scores[player.id] || {}, panelSize) : WAITING}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </ResponsiveContainer>
    );
  }

  return (
    <ResponsiveContainer className={className} {...props}>
      <div style={{ overflowX: 'auto', borderRadius: 'var(--radius-panel)', border: `1px solid ${border}` }}>
        {/*
          * THE SHEET FITS THE SCREEN; IT DOES NOT SCROLL SIDEWAYS.
          *
          * `tableLayout: fixed` is what makes that true. With the default auto
          * layout every column asks for the width of its widest content — an
          * 80px input plus 28px of padding, or an unbreakable `SENIOR JUDGE` —
          * and the table simply grows past its container: eleven columns needed
          * 1156px in an 837px card, so the Scorer had to scroll right to reach
          * the deductions and the final score, on the one screen where every
          * number has to be visible at once.
          *
          * Fixed layout inverts that. The table takes the width it HAS and
          * divides it: the participant column gets a fixed share (it holds two
          * lines of prose, not a number) and the rest split what is left
          * EQUALLY, so a 3-judge panel gets wide columns and a 5-judge panel
          * gets narrow ones without a number in this file changing.
          *
          * What each cell must then accept, because no cell can push back:
          *   - inputs fill their cell (`fluid`) instead of claiming 80px;
          *   - headers wrap. `SENIOR JUDGE` breaking over two lines is the
          *     mechanism, not a defect — `nowrap` here is what forced the
          *     overflow in the first place.
          *
          * `overflowX: auto` above stays as a backstop for a panel nobody has
          * seated yet; it should never have anything to scroll.
          */}
        <table aria-label="Score sheet" style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
          <colgroup>
            {/* Named athletes and squads, so it is given room; every other
                column holds a number and takes an equal share of the rest. */}
            <col style={{ width: '16%' }} />
          </colgroup>
          <thead>
            <tr style={{ background: elevated }}>
              {/* `Time Ded.` rather than `Deduction`: it is the time penalty —
                  the cell below derives it from the time — and the two-word
                  form wraps at its space instead of breaking mid-word in a
                  column this narrow, matching `Other Ded.` beside it. */}
              {['Participant', 'Time', ...judges.map(j => j.judgeType), 'Average', 'Time Ded.', 'Other Ded.', 'Final Score'].map((h, i) => {
                const judgeObj = judges[i - 2]; // offset by 2 (Participant, Time)
                const isJudgeCol = i >= 2 && i < 2 + judges.length;
                return (
                  <th key={i} scope="col" style={{ padding: '10px 8px', textAlign: 'left', fontSize: 10, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: textSecondary, borderBottom: `1px solid ${border}`, overflowWrap: 'break-word' }}>
                    {h === 'Time' ? <>{h} <span className="text-danger-fg">*</span></> : h}
                    {isJudgeCol && judgeObj?.name && (
                      <div style={{ fontSize: 10, fontWeight: 500, textTransform: 'none', letterSpacing: 0, color: 'rgb(var(--accent-fg))', marginTop: 2, opacity: 0.85 }}>{judgeObj.name}</div>
                    )}
                    {isJudgeCol && judgeObj?.isChiefCopy && (
                      <div style={{ fontSize: 9, fontWeight: 500, textTransform: 'none', letterSpacing: 0, color: textMuted, marginTop: 1 }}>Senior Judge&rsquo;s mark</div>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {players.map((player, ri) => (
              <tr key={player.id} style={{ background: ri % 2 === 0 ? surface : 'rgb(var(--ink) / 0.015)', borderBottom: `1px solid ${border}` }}>
                <td style={{ padding: '12px 8px', overflowWrap: 'break-word' }}>
                  <p style={{ fontWeight: 600, color: textPrimary, fontSize: 13 }}>{player.name}</p>
                  {player.teamName && <p style={{ fontSize: 11, color: textSecondary }}>{player.teamName}</p>}
                  {absentAction(player)}
                </td>
                <td style={{ padding: '12px 8px' }}>
                  {/* Field over button: the column is one equal share wide. */}
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                    <ScoreInputCell
                      value={scores[player.id]?.time}
                      onChange={val => onScoreChange(player.id, 'time', val)}
                      label={`${player.name}, Time`}
                      isLocked={cellLocked(player.id, 'time')}
                      placeholder="00:00"
                      type="text"
                      fluid
                    />
                    {lockButton(player)}
                    {pauseTag(player)}
                  </div>
                </td>
                {judges.map(judge => {
                  const field = fieldOf(judge);
                  return (
                    <td key={judge._id} style={{ padding: '12px 8px' }}>
                      <ScoreInputCell
                        value={scores[player.id]?.[field]}
                        onChange={val => onScoreChange(player.id, field, val)}
                        label={`${player.name}, ${judge.judgeType}`}
                        // The copy is typed once, in the Sr. Judge's own cell.
                        isLocked={cellLocked(player.id, field) || !!judge.isChiefCopy}
                        placeholder="0.0"
                        type="number"
                        fluid
                      />
                    </td>
                  );
                })}
                <td style={{ padding: '12px 8px' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                    <span style={{ background: `${alpha('rgb(var(--info-fg))', 0x18)}`, color: FG.info, borderRadius: 'var(--radius-control)', padding: '4px 8px', fontSize: 13, fontWeight: 600 }}>
                      {marksIn(player.id)
                        ? calculateAverageMarks(scores[player.id] || {}, panelSize).average.toFixed(2)
                        : WAITING}
                    </span>
                    {!marksIn(player.id) && (
                      <span style={{ fontSize: 9, color: textMuted, lineHeight: 1.3 }} data-testid="waiting-for-marks">Waiting for marks</span>
                    )}
                    {(() => {
                      if (!marksIn(player.id)) return null;
                      const result = calculateAverageMarks(scores[player.id] || {}, panelSize);
                      if (result.baseScoreApplied) {
                        return (
                          // Wraps: this badge is ~110px on one line and the
                          // column it sits in is narrower than that.
                          <span style={{ fontSize: 9, background: `${alpha(FG.warning, 0x22)}`, color: FG.warning, padding: '2px 6px', borderRadius: 4, fontWeight: 600, lineHeight: 1.3 }}>
                            Base Score (±{result.tolerance.toFixed(2)})
                          </span>
                        );
                      }
                      return null;
                    })()}
                  </div>
                </td>
                <td style={{ padding: '12px 8px' }}>
                  <ScoreInputCell
                    value={scores[player.id]?.deduction}
                    onChange={val => onScoreChange(player.id, 'deduction', val)}
                    label={`${player.name}, Time deduction`}
                    isLocked={cellLocked(player.id, 'deduction')}
                    placeholder="0.0"
                    type="number"
                    fluid
                  />
                </td>
                <td style={{ padding: '12px 8px' }}>
                  <ScoreInputCell
                    value={scores[player.id]?.otherDeduction}
                    onChange={val => onScoreChange(player.id, 'otherDeduction', val)}
                    label={`${player.name}, Other deduction`}
                    isLocked={cellLocked(player.id, 'otherDeduction')}
                    placeholder="0.0"
                    type="number"
                    fluid
                  />
                </td>
                <td style={{ padding: '12px 8px' }}>
                  <span style={{ background: `${alpha('rgb(var(--success-fg))', 0x18)}`, color: FG.success, borderRadius: 'var(--radius-control)', padding: '4px 8px', fontSize: 14, fontWeight: 700 }}>
                    {marksIn(player.id) ? calculateFinalScore(scores[player.id] || {}, panelSize) : WAITING}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ResponsiveContainer>
  );
};

// ─── ResponsiveTeamTable ──────────────────────────────────────────────────────
export const ResponsiveTeamTable = ({
  teams = [],
  onTeamClick,
  searchTerm = '',
  className = '',
  ...props
}) => {
  const { isMobile } = useResponsive();

  const TeamCard = ({ team, compact = false }) => (
    <div
      onClick={() => onTeamClick?.(team._id)}
      style={{
        background: elevated,
        border: `1px solid ${border}`,
        borderRadius: 'var(--radius-panel)',
        padding: compact ? '14px 16px' : '18px 20px',
        cursor: 'pointer',
        transition: 'border-color 0.15s, box-shadow 0.15s',
      }}
      onMouseEnter={e => { e.currentTarget.style.borderColor = `${alpha('rgb(var(--accent))', 0x55)}`; }}
      onMouseLeave={e => { e.currentTarget.style.borderColor = border; e.currentTarget.style.boxShadow = 'none'; }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}>
        <div style={{ flex: '1 1 0', minWidth: 0 }}>
          <p style={{ fontWeight: 700, color: textPrimary, fontSize: compact ? 14 : 16, marginBottom: 6 }}>
            {team.team?.name || team.name}
          </p>
          <p style={{ fontSize: 12, color: textSecondary, marginBottom: 2 }}>
            Coach: {team.coach?.name || 'Unassigned'}
          </p>
          {team.coach?.email && (
            <p style={{ fontSize: 11, color: textMuted }}>{team.coach.email}</p>
          )}
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0, width: 'auto' }}>
          <div style={{ background: `${alpha('rgb(var(--accent))', 0x18)}`, border: `1px solid ${alpha('rgb(var(--accent))', 0x30)}`, borderRadius: 'var(--radius-control)', padding: '8px 14px', marginBottom: 6 }}>
            <p style={{ fontSize: 11, color: 'rgb(var(--accent-fg))', fontWeight: 600, letterSpacing: '0.04em' }}>Players</p>
            <p style={{ fontSize: 22, fontWeight: 800, color: DATA_COLORS.violet }}>{team.players?.length || 0}</p>
          </div>
          <span style={{ fontSize: 12, color: 'rgb(var(--accent-fg))', fontWeight: 500 }}>View Details →</span>
        </div>
      </div>
    </div>
  );

  // Remove ResponsiveContainer wrapper to match parent container width
  return (
    <div className={className} {...props}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? 10 : 14 }}>
        {teams.length === 0 ? <EmptyState message="No teams found" /> : teams.map(team => (
          <TeamCard key={team._id} team={team} compact={isMobile} />
        ))}
      </div>
    </div>
  );
};

export default ResponsiveTable;
