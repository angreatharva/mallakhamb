/**
 * A competition's details as a form: the blank form, a stored meet as a form,
 * what is wrong with it, and the request body. Shared by the Super Admin's
 * Create / Edit popup and the public "Host a competition" page; the fields are
 * components/competition/CompetitionFormFields.
 */

import { levelLabel } from '@/utils/competition/levels';
import { APPARATUS, offeredApparatus } from '@/utils/scoring/apparatus';
import { isApparatusAllowedForGender } from '@/utils/scoring/copRules';
import { splitAgeGroups, customAgeGroupsError, selectedPairCount, buildAgeGroupPayload } from './customAgeGroupsForm';

/**
 * A stored date as the `YYYY-MM-DD` an `<input type="date">` wants.
 *
 * Sliced off the ISO string rather than read through the local-time getters:
 * these dates are stored as UTC midnight, and `getDate()` rolls the day
 * backwards for anyone west of Greenwich.
 *
 * @param {unknown} value
 * @returns {string}
 */
const toDateInputValue = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

/**
 * The `YYYY-MM-DD` one day earlier, for a date input's `max`.
 *
 * Both fee dates must land strictly BEFORE the start date, so capping the
 * picker at the start date itself would still offer one invalid day.
 *
 * @param {string} value - `YYYY-MM-DD`, or empty
 * @returns {string | undefined} undefined when there is nothing to cap against
 */
export const previousDay = (value) => {
  if (!value) return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return undefined;
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
};

export const TYPE_LABELS = { competition_1: 'Competition I', competition_2: 'Competition II', competition_3: 'Competition III' };

/**
 * A stored meet's apparatus, per type and gender, for the edit form. A meet
 * saved before the gender split has only `apparatusConfig`, which applied to
 * both genders — so that is what the form starts from (less Hanging for women).
 */
const apparatusByGenderOf = (comp) => Object.fromEntries(
  (comp?.competitionTypes || []).map((type) => [type, {
    Male: offeredApparatus(comp, type, 'Male'),
    Female: offeredApparatus(comp, type, 'Female'),
  }])
);

/**
 * The per-gender apparatus for the types actually selected, the per-type union
 * the older readers use, and the first selected type that runs nothing at all.
 * The server derives the union itself; it is sent for older servers.
 */
const activeApparatus = ({ competitionTypes, apparatusByGender }) => {
  const byGender = {};
  const config = {};
  let missing = null;
  for (const type of competitionTypes) {
    const entry = apparatusByGender?.[type] || {};
    const male = APPARATUS.filter((a) => (entry.Male || []).includes(a));
    const female = APPARATUS.filter((a) => (entry.Female || []).includes(a) && isApparatusAllowedForGender(a, 'Female'));
    const union = APPARATUS.filter((a) => male.includes(a) || female.includes(a));
    if (union.length === 0 && !missing) missing = TYPE_LABELS[type] || type;
    byGender[type] = { Male: male, Female: female };
    config[type] = union;
  }
  return { apparatusByGender: byGender, apparatusConfig: config, missing };
};

/**
 * Check the opening date, fee deadline and late fee against each other.
 *
 * Mirrors `normalizeFeeWindow` in
 * `Server/src/services/user/super-admin.service.js` so the super admin is told
 * what is wrong here rather than by a 400 from the API. The server still has
 * the last word — this is a courtesy, not the guard.
 *
 * Plain string comparison is correct for `YYYY-MM-DD`.
 *
 * @param {Object} form
 * @returns {string | null} the first problem found, or null
 */
const validateFeeWindow = ({ registrationOpenDate, feeDueDate, startDate, endDate, lateFee }) => {
  const amount = lateFee === '' || lateFee === undefined || lateFee === null ? 0 : Number(lateFee);
  if (!Number.isFinite(amount) || amount < 0) {
    return 'Enter a valid late fee (₹) — zero or more';
  }
  if (registrationOpenDate && feeDueDate && registrationOpenDate > feeDueDate) {
    return 'The last date to pay fees cannot be before the competition opening date';
  }
  /*
   * Both fee dates close BEFORE the meet opens.
   *
   * Money is settled in advance — a deadline that fell on or inside the
   * competition would leave a coach able to pay the base fee while their
   * athletes are already competing. `<` not `<=`: the day the meet starts is
   * itself too late.
   */
  if (registrationOpenDate && startDate && registrationOpenDate >= startDate) {
    return 'The competition opening date must be before the start date';
  }
  if (feeDueDate && startDate && feeDueDate >= startDate) {
    return 'The last date to pay fees must be before the start date';
  }
  if (feeDueDate && endDate && feeDueDate >= endDate) {
    return 'The last date to pay fees must be before the end date';
  }
  if (amount > 0 && !feeDueDate) {
    return 'Set a last date to pay fees before setting a late fee amount';
  }
  return null;
};

export const blankCompetitionForm = () => ({
    name: '', level: { value: 'district', label: 'District' }, competitionTypes: ['competition_1'], apparatusByGender: {},
    place: '', year: { value: new Date().getFullYear(), label: new Date().getFullYear().toString() }, startDate: '', endDate: '',
    description: '', admins: [], ageGroups: [], customAgeGroups: [], playerFee: '', apparatusFees: {}, maxTeamSize: null,
    registrationOpenDate: '', feeDueDate: '', lateFee: ''
  });

/** A stored competition, for the edit form. */
export const competitionToForm = (comp) => {
  const year = comp.year || new Date().getFullYear();
  return {
    name: comp.name, level: { value: comp.level, label: levelLabel(comp.level) },
    competitionTypes: comp.competitionTypes || [], apparatusByGender: apparatusByGenderOf(comp),
    place: comp.place, year: { value: year, label: year.toString() },
    startDate: comp.startDate.split('T')[0], endDate: comp.endDate.split('T')[0],
    description: comp.description || '', admins: comp.admins.map(a => a._id),
    ...splitAgeGroups(comp), playerFee: Number.isFinite(Number(comp.playerFee)) ? Number(comp.playerFee) : '', apparatusFees: comp.apparatusFees || {},
    maxTeamSize: comp.maxTeamSize ?? null,
    registrationOpenDate: toDateInputValue(comp.registrationOpenDate),
    feeDueDate: toDateInputValue(comp.feeDueDate),
    lateFee: Number.isFinite(Number(comp.lateFee)) && Number(comp.lateFee) > 0 ? Number(comp.lateFee) : ''
  };
};

/** The first thing wrong with the form, in words, or null. The server checks it all again. */
export const competitionFormError = (form) => {
  if (!selectedPairCount(form)) return 'Select at least one age group';
  const customError = customAgeGroupsError(form.customAgeGroups);
  if (customError) return customError;
  if (!form.competitionTypes.length) return 'Select at least one competition type';
  const { missing } = activeApparatus(form);
  if (missing) return `Select at least one apparatus for ${missing}`;
  if (!form.maxTeamSize) return 'Select the max team size per age group (4 or 6 players)';
  if (form.playerFee === '' || form.playerFee === undefined) return 'Enter a per-player fee (INR) for this competition';
  const playerFee = Number(form.playerFee);
  if (!Number.isFinite(playerFee) || playerFee < 0) return 'Enter a valid per-player fee (INR) for this competition';
  return validateFeeWindow(form);
};

/** The request body, less `year` and `admins`, which only creating a meet sends. */
export const competitionPayload = (form) => {
  const { apparatusByGender, apparatusConfig } = activeApparatus(form);
  return {
    name: form.name, level: form.level.value, place: form.place,
    startDate: form.startDate, endDate: form.endDate, description: form.description,
    competitionTypes: form.competitionTypes, apparatusByGender, apparatusConfig,
    ...buildAgeGroupPayload(form),
    playerFee: Number(form.playerFee),
    maxTeamSize: form.maxTeamSize,
    apparatusFees: form.apparatusFees,
    // `null` rather than omitted: an emptied date must CLEAR the stored one,
    // and a key that is absent from the body is left alone by the service.
    registrationOpenDate: form.registrationOpenDate || null,
    feeDueDate: form.feeDueDate || null,
    lateFee: form.lateFee === '' ? 0 : Number(form.lateFee),
  };
};
