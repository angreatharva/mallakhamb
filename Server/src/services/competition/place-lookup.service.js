/**
 * Which town is this device in? Google Geocoding, called from the server so
 * the key never reaches a browser.
 *
 * No GOOGLE_GEOCODING_API_KEY means the lookup is OFF, not broken: the
 * chooser screens then offer "choose a place" by hand.
 *
 * Coordinates are personal data: they are never stored and never logged, and
 * neither is the request URL (it also carries the key).
 *
 * @module services/competition/place-lookup.service
 */

const BaseError = require('../../errors/base.error');

const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
const TIMEOUT_MS = 6000;

class PlaceLookupUnavailableError extends BaseError {
  constructor(message = 'Location lookup is not available right now.') {
    super(message, 503, 'PLACE_LOOKUP_UNAVAILABLE');
  }
}

class PlaceLookupService {
  /** @param {{config: Object, logger: Object, fetchImpl?: Function}} deps */
  constructor({ config, logger, fetchImpl = globalThis.fetch }) {
    this.key = config?.get?.('geocoding')?.apiKey || '';
    this.logger = logger;
    this.fetch = fetchImpl;
  }

  /**
   * @param {number} latitude
   * @param {number} longitude
   * @returns {Promise<{town: string|null, names: string[]}>} `names` is every
   *   name a meet's Place may match: the town, then its district.
   */
  async lookup(latitude, longitude) {
    if (!this.key) throw new PlaceLookupUnavailableError();

    const query = new URLSearchParams({
      latlng: `${latitude},${longitude}`,
      // In India a city or town is `locality` and a district is level 3.
      result_type: 'locality|administrative_area_level_3',
      language: 'en',
      key: this.key,
    });

    let body;
    try {
      const res = await this.fetch(`${GEOCODE_URL}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      body = await res.json();
    } catch (error) {
      this.logger.warn('Place lookup failed', { error: error.name });
      throw new PlaceLookupUnavailableError();
    }
    if (body.status !== 'OK' && body.status !== 'ZERO_RESULTS') {
      // REQUEST_DENIED, OVER_QUERY_LIMIT…: the owner has to fix the key or quota.
      this.logger.error('Place lookup refused by Google', { status: body.status });
      throw new PlaceLookupUnavailableError();
    }

    const parts = (body.results || []).flatMap((r) => r.address_components || []);
    const named = (type) => parts.find((p) => p.types?.includes(type))?.long_name;
    const names = [...new Set([named('locality'), named('administrative_area_level_3')].filter(Boolean))];
    return { town: names[0] || null, names };
  }
}

module.exports = PlaceLookupService;
