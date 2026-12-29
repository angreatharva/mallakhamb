const PlaceLookupService = require('../../../../src/services/competition/place-lookup.service');

const service = new PlaceLookupService();

describe('PlaceLookupService', () => {
  it.each([
    ['Dadar', 19.018, 72.843],
    ['Thane', 19.2, 72.97],
    ['Panvel', 18.99, 73.117],
    ['Vasai', 19.383, 72.828],
    ['Virar', 19.456, 72.811],
  ])('%s is near Mumbai, and not near Pune', (town, latitude, longitude) => {
    const place = service.lookup(latitude, longitude);
    expect(place.town).toBe(town);
    expect(place.names).toContain('mumbai');
    expect(place.names).not.toContain('pune');
  });

  it('Pimpri is near Pune, and not near Mumbai', () => {
    const { names } = service.lookup(18.63, 73.8);
    expect(names).toContain('pune');
    expect(names).not.toContain('mumbai');
  });

  it('knows old and new names', () => {
    expect(service.lookup(19.877, 75.343).names).toEqual(expect.arrayContaining(['aurangabad', 'chhatrapati sambhajinagar']));
    expect(service.lookup(18.18, 76.04).names).toEqual(expect.arrayContaining(['dharashiv', 'osmanabad']));
    expect(service.lookup(20, 73.79).names).toEqual(expect.arrayContaining(['nashik', 'nasik']));
  });

  it("a shared name means the bigger town: Bihar's Aurangabad does not match Maharashtra's meets", () => {
    const place = service.lookup(24.752, 84.374);
    expect(place.town).toBe('Aurangabad');
    expect(place.names).not.toContain('aurangabad');
  });

  it('names nothing far from every Indian town', () => {
    expect(service.lookup(51.5, -0.12)).toEqual({ town: null, names: [] });
  });
});
