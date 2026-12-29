/**
 * Which towns is this device near? Answered from a town list in this folder
 * (GeoNames, CC BY 4.0, built by scripts/buildIndiaTowns.js), so a position
 * never leaves this server. India only.
 *
 * Coordinates are personal data: they are never stored and never logged.
 *
 * @module services/competition/place-lookup.service
 */

const TOWNS = require('./india-towns.json');

/** Far enough for Virar to see Mumbai's meets, not for Pune to. */
const NEARBY_KM = 50;
const KM_PER_DEGREE = 111.2;

/** Flat-earth distance: exact enough at this range. */
const kmBetween = (lat1, lon1, lat2, lon2) => KM_PER_DEGREE * Math.hypot(
  lat2 - lat1,
  (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180))
);

class PlaceLookupService {
  /**
   * @param {number} latitude
   * @param {number} longitude
   * @returns {{town: string|null, names: string[]}} the nearest town, and every
   *   name a nearby meet's Place may match, nearest first.
   */
  lookup(latitude, longitude) {
    const near = TOWNS
      .map(([town, lat, lon, names]) => ({ town, names, km: kmBetween(latitude, longitude, lat, lon) }))
      .filter(({ km }) => km <= NEARBY_KM)
      .sort((a, b) => a.km - b.km);
    return { town: near[0]?.town ?? null, names: near.flatMap(({ names }) => names) };
  }
}

module.exports = PlaceLookupService;
