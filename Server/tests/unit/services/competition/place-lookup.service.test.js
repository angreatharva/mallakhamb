const PlaceLookupService = require('../../../../src/services/competition/place-lookup.service');

const part = (long_name, ...types) => ({ long_name, types });
const build = (reply, apiKey = 'secret-key') => {
  const logger = { warn: jest.fn(), error: jest.fn() };
  const fetchImpl = jest.fn(async () => {
    if (reply instanceof Error) throw reply;
    return { json: async () => reply };
  });
  const service = new PlaceLookupService({ config: { get: () => ({ apiKey }) }, logger, fetchImpl });
  return { service, logger, fetchImpl };
};

describe('PlaceLookupService', () => {
  it('answers the town first, then the district', async () => {
    const { service, fetchImpl } = build({
      status: 'OK',
      results: [
        { address_components: [part('Baramati', 'locality', 'political'), part('Pune', 'administrative_area_level_3')] },
        { address_components: [part('Pune', 'administrative_area_level_3')] },
      ],
    });
    await expect(service.lookup(18.151, 74.578)).resolves.toEqual({ town: 'Baramati', names: ['Baramati', 'Pune'] });
    expect(new URL(fetchImpl.mock.calls[0][0]).searchParams.get('latlng')).toBe('18.151,74.578');
  });

  it('falls back to the district, and to nothing at sea', async () => {
    const rural = build({ status: 'OK', results: [{ address_components: [part('Satara', 'administrative_area_level_3')] }] });
    await expect(rural.service.lookup(17.6, 74)).resolves.toEqual({ town: 'Satara', names: ['Satara'] });
    const sea = build({ status: 'ZERO_RESULTS', results: [] });
    await expect(sea.service.lookup(0, 0)).resolves.toEqual({ town: null, names: [] });
  });

  it('is off without a key, and calls nobody', async () => {
    const { service, fetchImpl } = build({}, '');
    await expect(service.lookup(19, 72)).rejects.toMatchObject({ statusCode: 503, code: 'PLACE_LOOKUP_UNAVAILABLE' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['Google refuses', { status: 'REQUEST_DENIED' }],
    ['the network fails', new Error('GET https://x?latlng=19.12,72.85&key=secret-key')],
  ])('answers 503 when %s, logging neither the key nor the position', async (_name, reply) => {
    const { service, logger } = build(reply);
    await expect(service.lookup(19.12, 72.85)).rejects.toMatchObject({ statusCode: 503 });
    const logged = JSON.stringify([...logger.warn.mock.calls, ...logger.error.mock.calls]);
    expect(logged).not.toMatch(/secret-key|19\.12|72\.85/);
  });
});
