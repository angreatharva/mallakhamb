/**
 * The ONE catalogue of what a certificate field can print
 * (docs/participation-certificates-plan.md §3).
 *
 * A template field names a `bind`; this module says what that bind means, what
 * kind of field may use it, and how to read its value from an issue snapshot
 * (+ the meet). New templates never need code: they pick from this list.
 *
 * Choice binds also carry the values an option may map to and the words the
 * detector recognises for each value, so "Men's", "Boys" and "Male" on three
 * different templates all mean `Male`.
 *
 * @module services/certificates/certificate-bindings
 */

const APPARATUS = Object.freeze({
  pole: 'Pole Mallakhamb',
  rope: 'Rope Mallakhamb',
  hanging: 'Hanging Mallakhamb',
});

/** Display date range: "12th & 13th December 2026", "30th November – 2nd December 2026". */
function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function dateRange(start, end) {
  if (!start) return '';
  const a = new Date(start);
  const b = end ? new Date(end) : a;
  const da = a.getUTCDate(); const db = b.getUTCDate();
  const ma = a.getUTCMonth(); const mb = b.getUTCMonth();
  const ya = a.getUTCFullYear(); const yb = b.getUTCFullYear();
  if (ya === yb && ma === mb) {
    if (da === db) return `${ordinal(da)} ${MONTHS[ma]} ${ya}`;
    if (db === da + 1) return `${ordinal(da)} & ${ordinal(db)} ${MONTHS[ma]} ${ya}`;
    return `${ordinal(da)} – ${ordinal(db)} ${MONTHS[ma]} ${ya}`;
  }
  if (ya === yb) return `${ordinal(da)} ${MONTHS[ma]} – ${ordinal(db)} ${MONTHS[mb]} ${ya}`;
  return `${ordinal(da)} ${MONTHS[ma]} ${ya} – ${ordinal(db)} ${MONTHS[mb]} ${yb}`;
}

/**
 * kind: 'text' | 'choice'. `read(ctx)` → string for text, string[] for choice
 * (the values that APPLY to this player). `values` (choice only) → the option
 * values allowed, each with the words the detector matches.
 */
const BINDINGS = Object.freeze({
  'player.fullName': { kind: 'text', label: 'Player name', read: ({ s }) => s.fullName },
  'player.firstName': { kind: 'text', label: 'First name', read: ({ s }) => s.firstName },
  'player.lastName': { kind: 'text', label: 'Last name', read: ({ s }) => s.lastName },
  'team.name': { kind: 'text', label: 'Team / institution', read: ({ s }) => s.teamName },
  'coach.fullName': { kind: 'text', label: 'Coach name', read: ({ s }) => s.coachName },
  'entry.ageGroup': { kind: 'text', label: 'Age group', read: ({ s }) => s.ageGroupLabel || s.ageGroup },
  'competition.name': { kind: 'text', label: 'Competition name', read: ({ meet }) => meet?.name || '' },
  'competition.place': { kind: 'text', label: 'Competition place', read: ({ meet }) => meet?.place || '' },
  'competition.dates': { kind: 'text', label: 'Competition dates', read: ({ meet }) => dateRange(meet?.startDate, meet?.endDate) },
  'certificate.number': { kind: 'text', label: 'Certificate number', read: ({ issue }) => issue?.number || '' },
  'issue.date': { kind: 'text', label: 'Issue date', read: ({ issue }) => dateRange(issue?.issuedAt || new Date()) },
  'entry.gender': {
    kind: 'choice',
    label: 'Gender',
    multi: false,
    read: ({ s }) => (s.gender ? [s.gender] : []),
    values: [
      { value: 'Male', label: 'Male', words: ["men's", 'mens', 'men', 'boys', "boys'", 'boy', 'male', 'purush'] },
      { value: 'Female', label: 'Female', words: ["women's", 'womens', 'women', 'girls', "girls'", 'girl', 'female', 'mahila'] },
    ],
  },
  'entry.apparatus': {
    kind: 'choice',
    label: 'Apparatus',
    multi: true,
    read: ({ s }) => s.apparatus || [],
    values: [
      { value: APPARATUS.pole, label: 'Pole', words: ['pole'] },
      { value: APPARATUS.rope, label: 'Rope', words: ['rope'] },
      { value: APPARATUS.hanging, label: 'Hanging', words: ['hanging'] },
    ],
  },
});

/** The catalogue as the editor sees it (no functions). */
function catalogue() {
  return Object.entries(BINDINGS).map(([bind, b]) => ({
    bind,
    kind: b.kind,
    label: b.label,
    multi: b.multi || false,
    values: b.values ? b.values.map(({ value, label }) => ({ value, label })) : undefined,
  }));
}

function bindingOf(bind) {
  return BINDINGS[bind] || null;
}

/** 'ARYA  patil' → 'Arya Patil' (keeps "D'Souza", "Patil-Kale"). */
function titleCase(text) {
  return String(text || '').toLowerCase().replace(/(^|[\s'\-.])([a-z])/g, (m, p, c) => p + c.toUpperCase());
}

function applyCase(text, mode) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (mode === 'upper') return t.toUpperCase();
  if (mode === 'title') return titleCase(t);
  return t;
}

/**
 * Read a field's value for one certificate.
 * @returns {string|string[]}
 */
function valueFor(field, ctx) {
  const b = bindingOf(field.bind);
  if (!b) return field.type === 'choice' ? [] : '';
  const raw = b.read({ s: ctx.snapshot || {}, meet: ctx.meet, issue: ctx.issue });
  if (field.type === 'choice') return (raw || []).map(String);
  return applyCase(raw, field.case || 'as-is');
}

module.exports = {
  BINDINGS,
  APPARATUS,
  catalogue,
  bindingOf,
  valueFor,
  applyCase,
  titleCase,
  dateRange,
};
