import PropTypes from 'prop-types';
import Dropdown from '@/components/auth/Dropdown';
import { DarkInput, DarkTextarea } from '@/components/admin/DarkFields';
import { ALL_AGE_GROUPS, isAgeGroupValidForGender } from '@/hooks/useAgeGroups';
import { DATA_COLORS, alpha } from '@/styles/tokens';
import { CUSTOM_AGE_GROUP_LABEL_MAX, MAX_CUSTOM_AGE_GROUPS } from '@/utils/competition/ageEligibility';
import { previousDay } from '@/utils/competition/competitionForm';
import { blankCustomRow, rangeText } from '@/utils/competition/customAgeGroupsForm';
import { COMPETITION_LEVELS, levelLabel } from '@/utils/competition/levels';
import { APPARATUS } from '@/utils/scoring/apparatus';
import { isApparatusAllowedForGender } from '@/utils/scoring/copRules';
import { TEAM_SIZE_OPTIONS } from '@/utils/scoring/teamSize';

/** The two columns of the Competition Types & Apparatus picker. */
const GENDER_COLUMNS = [
  { gender: 'Male', label: 'Male', accent: DATA_COLORS.blue },
  { gender: 'Female', label: 'Female', accent: DATA_COLORS.pink },
];

/**
 * A competition's details, for the Super Admin's Create / Edit popup and the
 * public "Host a competition" page. The state, checks and payload are in
 * utils/competition/competitionForm. `showYear` is off on the public page,
 * where the server takes the year from the start date.
 */
const CompetitionFormFields = ({ form, setForm, places = [], showYear = true }) => {
  // This grid offers every bracket and disables the pairings that do not
  // exist, so it needs both genders' brackets rather than one gender's list.
  const defaultAgeGroups = ALL_AGE_GROUPS;
  const ageGroupLabels = {
    Under10:'Under 10', Under12:'Under 12', Under14:'Under 14',
    Under16:'Under 16 (Girls)', Under18:'Under 18 (Boys)',
    Above16:'Above 16 (Girls)', Above18:'Above 18 (Boys)'
  };

  const toggleCompetitionType = (type) => setForm(prev => ({
    ...prev, competitionTypes: prev.competitionTypes.includes(type)
      ? prev.competitionTypes.filter(t => t !== type)
      : [...prev.competitionTypes, type]
  }));

  const toggleGenderApparatus = (type, gender, app) => setForm(prev => {
    const forType = prev.apparatusByGender[type] || { Male: [], Female: [] };
    const current = forType[gender] || [];
    const next = current.includes(app) ? current.filter(a => a !== app) : [...current, app];
    return {
      ...prev,
      apparatusByGender: { ...prev.apparatusByGender, [type]: { ...forType, [gender]: next } },
    };
  });

  const toggleAgeGroup = (ag, gender) => setForm(prev => {
    const groups = [...prev.ageGroups];
    const idx = groups.findIndex(g => g.ageGroup === ag && g.gender === gender);
    if (idx >= 0) groups.splice(idx, 1); else groups.push({ ageGroup: ag, gender });
    return { ...prev, ageGroups: groups };
  });

  /**
   * The late-fee field is only meaningful once there is a deadline to be late
   * for, so the hint says which of the two states it is in rather than letting
   * a super admin type an amount that can never be charged.
   */
  const lateFeeHint = form.feeDueDate
    ? `Added per athlete on top of the base fee for any payment made after ${form.feeDueDate}`
      + `, up to 23:59 on the end date. Leave blank or 0 for no penalty.`
    : 'Set a "Last Date to Pay Fees" above first — with no deadline there is nothing to be late for.';

  const addCustomAgeGroup = () => {
    const row = blankCustomRow(); // outside the updater: StrictMode runs updaters twice
    setForm(prev => ({ ...prev, customAgeGroups: [...prev.customAgeGroups, row] }));
  };
  const updateCustomAgeGroup = (index, change) => setForm(prev => ({
    ...prev, customAgeGroups: prev.customAgeGroups.map((row, i) => (i === index ? { ...row, ...change } : row)),
  }));
  const removeCustomAgeGroup = (index) => setForm(prev => ({
    ...prev, customAgeGroups: prev.customAgeGroups.filter((_, i) => i !== index),
  }));

  const isAgeGroupSelected = (ag, gender) => form.ageGroups.some(g => g.ageGroup === ag && g.gender === gender);

  /**
   * Every gender/age-group pair that actually exists.
   *
   * The grid offers all fourteen cells and disables the ones a gender does not
   * compete in — Under 16 is a girls' bracket, Under 18 a boys' one. "Select
   * all" has to mean all the REAL pairs, not all the cells, or it would post
   * categories no athlete can be entered for and the server would reject them.
   */
  const allValidAgeGroupPairs = defaultAgeGroups.flatMap(ageGroup =>
    ['Male', 'Female']
      .filter(gender => isAgeGroupValidForGender(ageGroup, gender))
      .map(gender => ({ ageGroup, gender }))
  );

  const allAgeGroupsSelected =
    form.ageGroups.length >= allValidAgeGroupPairs.length
    && allValidAgeGroupPairs.every(({ ageGroup, gender }) => isAgeGroupSelected(ageGroup, gender));

  const toggleAllAgeGroups = () => setForm(prev => ({
    ...prev,
    ageGroups: allAgeGroupsSelected ? [] : allValidAgeGroupPairs.map(pair => ({ ...pair })),
  }));

  return (
    <>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <DarkInput label="Competition Name" required placeholder="Name" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <Dropdown 
          label="Level" 
          // From the shared level list, so a level added there (DSO,
          // University) can be given to a meet without touching this form.
          options={COMPETITION_LEVELS.map((value) => ({ value, label: levelLabel(value) }))}
          value={form.level}
          onChange={(option) => setForm({ ...form, level: option })}
          placeholder="Select level"
        />
        <DarkInput label="Place" required placeholder="City, e.g. Mumbai" value={form.place}
          list="competition-places" hint="People near this city see the competition first. Add a venue before the city: Dadar, Mumbai."
          onChange={(e) => setForm({ ...form, place: e.target.value })} />
        <datalist id="competition-places">
          {places.map((place) => <option key={place} value={place} />)}
        </datalist>
        {showYear && (
          <Dropdown 
            label="Year" 
            options={Array.from({ length: 10 }, (_, i) => {
              const year = new Date().getFullYear() - 2 + i;
              return { value: year, label: year.toString() };
            })}
            value={form.year}
            onChange={(option) => setForm({ ...form, year: option })}
            placeholder="Select year"
          />
        )}
        {/*
          * Chronological order: registration opens, fees fall due, then the
          * meet runs. Both fee dates have to land before the meet starts, so
          * reading them in the order they happen is also the order they are
          * filled in — and the pickers below cap themselves at the day before
          * the start date, so an invalid day cannot be chosen in the first
          * place.
          */}
        <DarkInput label="Competition Opening Date" type="date"
          value={form.registrationOpenDate}
          hint="Coaches cannot pay before this day. Must be before the start date. Leave blank to accept payment straight away."
          max={previousDay(form.startDate)}
          onChange={(e) => setForm({ ...form, registrationOpenDate: e.target.value })} />
        <DarkInput label="Last Date to Pay Fees" type="date"
          value={form.feeDueDate}
          hint="Last day the base fee alone is accepted. Must be before the start date. Leave blank for no late fee."
          min={form.registrationOpenDate || undefined}
          max={previousDay(form.startDate)}
          onChange={(e) => setForm({ ...form, feeDueDate: e.target.value })} />
        <DarkInput label="Start Date" required type="date" value={form.startDate}
          onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
        <DarkInput label="End Date" required type="date" value={form.endDate}
          min={form.startDate || undefined}
          onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
      </div>

      {/* Player Fee */}
      <DarkInput 
        label="BASE FEE (Per-player ₹)" 
        required 
        type="number" 
        min="0"
        step="1"
        placeholder="e.g. 500" 
        value={form.playerFee === '' || form.playerFee === undefined ? '' : form.playerFee}
        hint="This is the default per-player entry fee. Apparatus-wise fees (below) will be added on top of this amount."
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === '') {
            setForm({ ...form, playerFee: '' });
            return;
          }
          const n = Number(raw);
          setForm({ ...form, playerFee: Number.isFinite(n) ? n : '' });
        }}
      />

      {/* Late Fee */}
      <DarkInput
        label="LATE FEE (Per-player ₹)"
        type="number"
        min="0"
        step="1"
        placeholder="e.g. 200"
        value={form.lateFee === '' || form.lateFee === undefined ? '' : form.lateFee}
        hint={lateFeeHint}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === '') {
            setForm({ ...form, lateFee: '' });
            return;
          }
          const n = Number(raw);
          setForm({ ...form, lateFee: Number.isFinite(n) ? n : '' });
        }}
      />

      {/* COP: ages are measured on 31 December of the year the meet is held. */}
      {form.startDate && (
        <p className="type-caption text-fg-muted m-0">
          Players&apos; ages are counted on 31 Dec {form.startDate.slice(0, 4)} (the year of the start date).
        </p>
      )}

      {/* Apparatus Fees (Optional) */}
      <div>
        <p className="type-tag mb-3 text-accent-fg">
          APPARATUS-WISE FEES (Optional)
        </p>
        <div className="space-y-3 p-4 rounded-xl border bg-surface-sunken border-line">
          <p className="text-xs text-fg-muted mb-4 leading-relaxed">
            Enter any additional fees for specific apparatuses here. These will be <strong>added on top</strong> of the base per-player fee. Leave blank for no additional charge.
          </p>
          {['Pole Mallakhamb', 'Hanging Mallakhamb', 'Rope Mallakhamb'].map(app => (
            <DarkInput
              key={app}
              label={`${app} Fee (₹)`}
              type="number"
              min="0"
              step="1"
              placeholder={`Base fee applied if blank`}
              value={form.apparatusFees?.[app] ?? ''}
              onChange={(e) => {
                const raw = e.target.value;
                setForm(prev => {
                  const newFees = { ...(prev.apparatusFees || {}) };
                  if (raw === '') {
                    delete newFees[app];
                  } else {
                    const n = Number(raw);
                    if (Number.isFinite(n)) newFees[app] = n;
                  }
                  return { ...prev, apparatusFees: newFees };
                });
              }}
            />
          ))}
        </div>
      </div>

      {/* Max Team Size — per team, per gender + age group */}
      <div>
        <p className="type-tag mb-3 text-accent-fg">
          Max Team Size (per age group) <span className="text-danger-fg">*</span>
        </p>
        <div role="radiogroup" aria-label="Max team size per age group" className="grid grid-cols-2 gap-3">
          {TEAM_SIZE_OPTIONS.map((option) => {
            const checked = form.maxTeamSize === option.value;
            return (
              <label key={option.value}
                className="flex flex-col gap-0.5 p-3 rounded-xl border cursor-pointer transition-all duration-200 min-h-[44px]"
                style={{
                  background: checked ? `${alpha('rgb(var(--accent))', 0x14)}` : 'rgb(var(--ink) / 0.02)',
                  borderColor: checked ? 'rgb(var(--accent))' : 'var(--line)',
                }}>
                <input type="radio" name="maxTeamSize" className="sr-only" checked={checked}
                  onChange={() => setForm(prev => ({ ...prev, maxTeamSize: option.value }))} />
                <span className="text-sm font-bold text-ink">{option.value} Players</span>
                <span className="text-xs text-fg-muted">Best {option.counted} scores count per apparatus</span>
              </label>
            );
          })}
        </div>
        <p className="text-xs text-fg-muted mt-2">
          A coach can enter at most this many athletes per age group, and the Team Championship counts the best {TEAM_SIZE_OPTIONS.map(o => o.counted).join(' / ')}.
        </p>
      </div>

      {/* Competition Types & Apparatus */}
      <div>
        <p className="type-tag mb-3 text-accent-fg">
          Competition Types & Apparatus <span className="text-danger-fg">*</span>
        </p>
        <div className="space-y-4">
          {[
            { id: 'competition_1', label: 'Competition I', desc: 'Team Championship & Qualifier' },
            { id: 'competition_2', label: 'Competition II', desc: 'All Round Individual Final' },
            { id: 'competition_3', label: 'Competition III', desc: 'Apparatus Championship' },
          ].map(ct => {
            const checked = form.competitionTypes.includes(ct.id);
            return (
              <div key={ct.id} className="p-3 rounded-xl border transition-all duration-200"
                style={{ background: checked ? `${alpha('rgb(var(--accent))', 0x08)}` : 'rgb(var(--ink) / 0.02)', borderColor: checked ? `${alpha('rgb(var(--accent))', 0x40)}` : 'var(--line)' }}>
                <label className="flex items-start gap-3 cursor-pointer mb-2">
                  <input type="checkbox" className="sr-only" checked={checked} onChange={() => toggleCompetitionType(ct.id)} />
                  <div className="w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 mt-0.5 transition-all"
                    style={{ background: checked ? 'rgb(var(--accent))' : 'transparent', borderColor: checked ? 'rgb(var(--accent))' : 'rgb(var(--ink) / 0.3)' }}>
                    {checked && <svg className="w-2.5 h-2.5 text-ink" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>}
                  </div>
                  <div>
                    <p className="text-sm font-bold text-ink">{ct.label}</p>
                    <p className="text-xs text-fg-muted">{ct.desc}</p>
                  </div>
                </label>
                
                {checked && (
                  /* Male on the left, Female on the right: each gender runs
                     its own apparatus in each competition type. */
                  <div className="ml-7 mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {GENDER_COLUMNS.map(({ gender, label, accent }) => (
                      <div key={gender} className="pl-3 border-l-2 space-y-2" style={{ borderColor: `${alpha(accent, 0x50)}` }}>
                        <p className="text-[10px] font-bold tracking-wider uppercase mb-1" style={{ color: accent }}>{label}</p>
                        {APPARATUS.map(app => {
                          const allowed = isApparatusAllowedForGender(app, gender);
                          const appChecked = allowed && (form.apparatusByGender[ct.id]?.[gender] || []).includes(app);
                          return (
                            <label key={app} className={`flex items-center gap-2 ${allowed ? 'cursor-pointer' : 'cursor-not-allowed opacity-40'}`}
                              title={allowed ? undefined : "Not part of the women's events (COP §11)"}>
                              <input type="checkbox" className="sr-only" checked={appChecked} disabled={!allowed}
                                onChange={() => toggleGenderApparatus(ct.id, gender, app)} />
                              <div className="w-3.5 h-3.5 rounded border flex items-center justify-center flex-shrink-0 transition-all"
                                style={{ background: appChecked ? 'rgb(var(--accent))' : 'transparent', borderColor: appChecked ? 'rgb(var(--accent))' : 'rgb(var(--ink) / 0.3)' }}>
                                {appChecked && <svg className="w-2 h-2 text-ink" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>}
                              </div>
                              <span className="text-xs font-semibold text-ink/80">{app}</span>
                            </label>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <DarkTextarea label="Description" placeholder="Optional description…" rows={3} value={form.description}
        onChange={(e) => setForm({ ...form, description: e.target.value })} />

      {/* Age Groups */}
      <div>
        <div className="flex items-center justify-between gap-3 mb-3">
          <p className="type-tag text-accent-fg">
            Age Groups <span className="text-danger-fg">*</span>
          </p>
          {/* Fourteen cells is a lot of clicking for the common case, which is
              "run every category". Clicking it again clears the lot. */}
          <label className="flex items-center gap-2 p-2 -mr-2 rounded-lg cursor-pointer transition-all tap-safe">
            <input type="checkbox" className="sr-only" checked={allAgeGroupsSelected} onChange={toggleAllAgeGroups} />
            <div className="w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 transition-all"
              style={{ background: allAgeGroupsSelected ? 'rgb(var(--accent))' : 'transparent', borderColor: allAgeGroupsSelected ? 'rgb(var(--accent))' : 'rgb(var(--ink) / 0.3)' }}>
              {allAgeGroupsSelected && <svg className="w-2.5 h-2.5 text-ink" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>}
            </div>
            <span className="text-xs font-bold text-ink/70 whitespace-nowrap">
              Select All ({form.ageGroups.length}/{allValidAgeGroupPairs.length})
            </span>
          </label>
        </div>
        {/* `relative` for the same reason as the dialog body: this list
            scrolls, so the `.sr-only` inputs inside it need it as their
            containing block or they stay behind when it moves. */}
        <div className="relative space-y-2 max-h-56 overflow-y-auto pr-1">
          {defaultAgeGroups.map(ag => (
            <div key={ag} className="p-3 rounded-xl border bg-surface-sunken border-line">
              <p className="text-xs font-bold text-ink/60 mb-2">{ageGroupLabels[ag]}</p>
              <div className="grid grid-cols-2 gap-2">
                {['Male','Female'].map(gender => {
                  const valid = isAgeGroupValidForGender(ag, gender);
                  const checked = isAgeGroupSelected(ag, gender);
                  return (
                    <label key={gender} className={`flex items-center gap-2 p-2 rounded-lg cursor-pointer transition-all ${!valid ? 'opacity-30 cursor-not-allowed' : ''}`}
                      style={{ background: checked && valid ? `${alpha('rgb(var(--accent))', 0x12)}` : 'transparent' }}>
                      <input type="checkbox" className="sr-only" checked={checked} disabled={!valid} onChange={() => valid && toggleAgeGroup(ag, gender)} />
                      <div className="w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 transition-all"
                        style={{ background: checked && valid ? 'rgb(var(--accent))' : 'transparent', borderColor: checked && valid ? 'rgb(var(--accent))' : 'rgb(var(--ink) / 0.3)' }}>
                        {checked && valid && <svg className="w-2.5 h-2.5 text-ink" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>}
                      </div>
                      <span className="text-xs font-semibold text-ink/70">{gender}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        {/* Custom age groups (owner, 2026-11-15): this meet's own, beside the
            COP ones — a name, an age range on 31 Dec of the meet year, and
            which genders run it. */}
        <div className="mt-4">
          <div className="flex items-center justify-between gap-3 mb-2">
            <p className="type-tag text-accent-fg">Custom Age Groups</p>
            <button type="button" onClick={addCustomAgeGroup}
              disabled={form.customAgeGroups.length >= MAX_CUSTOM_AGE_GROUPS}
              className="text-xs font-bold px-3 py-2 rounded-lg border border-line text-accent-fg tap-safe disabled:opacity-40">
              + Add custom age group
            </button>
          </div>
          <p className="text-xs text-ink/60 mb-2">
            For groups the COP list does not have, e.g. &ldquo;Under 11&rdquo; (max 11) or &ldquo;Veterans 35+&rdquo; (min 35).
            Age is on 31 Dec of the competition year; leave an end blank for no limit.
          </p>
          <div className="space-y-2">
            {form.customAgeGroups.map((row, i) => (
              <div key={row.uid} className="p-3 rounded-xl border bg-surface-sunken border-line" data-testid="custom-age-group-row">
                <div className="grid grid-cols-1 sm:grid-cols-[1fr_5.5rem_5.5rem_auto] gap-2 items-end">
                  <DarkInput id={`custom-age-name-${row.uid}`} label="Name" required placeholder="e.g. Under 11" maxLength={CUSTOM_AGE_GROUP_LABEL_MAX}
                    value={row.label} onChange={(e) => updateCustomAgeGroup(i, { label: e.target.value })} />
                  <DarkInput id={`custom-age-min-${row.uid}`} label="Min age" placeholder="—" type="text" inputMode="numeric" maxLength={2}
                    value={row.minAge} onChange={(e) => updateCustomAgeGroup(i, { minAge: e.target.value.replace(/\D/g, '') })} />
                  <DarkInput id={`custom-age-max-${row.uid}`} label="Max age" placeholder="—" type="text" inputMode="numeric" maxLength={2}
                    value={row.maxAge} onChange={(e) => updateCustomAgeGroup(i, { maxAge: e.target.value.replace(/\D/g, '') })} />
                  <button type="button" onClick={() => removeCustomAgeGroup(i)} aria-label={`Remove ${row.label || 'custom age group'}`}
                    className="text-xs font-bold px-3 py-2 rounded-lg border border-line text-danger-fg tap-safe">
                    Remove
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  {['Male', 'Female'].map((gender) => (
                    <label key={gender} className="flex items-center gap-2 p-2 rounded-lg cursor-pointer transition-all"
                      style={{ background: row[gender] ? `${alpha('rgb(var(--accent))', 0x12)}` : 'transparent' }}>
                      <input type="checkbox" className="sr-only" checked={row[gender]} onChange={() => updateCustomAgeGroup(i, { [gender]: !row[gender] })} />
                      <div className="w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 transition-all"
                        style={{ background: row[gender] ? 'rgb(var(--accent))' : 'transparent', borderColor: row[gender] ? 'rgb(var(--accent))' : 'rgb(var(--ink) / 0.3)' }}>
                        {row[gender] && <svg className="w-2.5 h-2.5 text-ink" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>}
                      </div>
                      <span className="text-xs font-semibold text-ink/70">{gender === 'Male' ? 'Boys' : 'Girls'}</span>
                    </label>
                  ))}
                  {rangeText(row.minAge, row.maxAge) && (
                    <span className="text-xs text-ink/60 ml-auto">{rangeText(row.minAge, row.maxAge)}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
};

CompetitionFormFields.propTypes = {
  form: PropTypes.object.isRequired,
  setForm: PropTypes.func.isRequired,
  places: PropTypes.arrayOf(PropTypes.string),
  showYear: PropTypes.bool,
};

export default CompetitionFormFields;
