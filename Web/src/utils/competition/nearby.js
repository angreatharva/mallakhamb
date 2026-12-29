/**
 * Matching a meet's Place (free text typed by the Super Admin) against the
 * names of the towns a device is near. A convenience filter, never a permission.
 */

/** Old name → official name, so the picker lists each city once. */
const RENAMED = {
  aurangabad: 'chhatrapati sambhajinagar',
  osmanabad: 'dharashiv',
  ahmednagar: 'ahilyanagar',
  bombay: 'mumbai',
  poona: 'pune',
};

/** One spelling per place: case, extra spaces, "District" and renames ignored. */
export const placeKey = (name) => {
  const key = String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/ district$/, '');
  return RENAMED[key] || key;
};

/** "Dadar, Mumbai" is in Dadar and in Mumbai — but "Navi Mumbai" is not in Mumbai. */
const keysOf = (place) => [place, ...String(place ?? '').split(/[,/()]/)].map(placeKey).filter(Boolean);

/**
 * The meets in one of `names`; every meet when there is no name to match.
 *
 * @param {Array<Object>} competitions
 * @param {string[]} [names]
 * @returns {Array<Object>}
 */
export const competitionsIn = (competitions, names) => {
  const list = Array.isArray(competitions) ? competitions : [];
  if (!names?.length) return list;
  const wanted = new Set(names.map(placeKey));
  return list.filter((c) => keysOf(c?.place).some((key) => wanted.has(key)));
};

/** Every distinct Place in a list, for a picker. */
export const placesOf = (competitions) => {
  const byKey = new Map();
  for (const c of Array.isArray(competitions) ? competitions : []) {
    const key = placeKey(c?.place);
    if (key && !byKey.has(key)) byKey.set(key, c.place.trim());
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
};
