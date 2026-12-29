import { describe, it, expect } from 'vitest';
import { competitionsIn, placesOf } from './nearby';

const at = (...places) => places.map((place) => ({ place }));
const found = (places, names) => competitionsIn(at(...places), names).map((c) => c.place);

describe('competitionsIn', () => {
  it('ignores case and spaces', () => {
    expect(found(['Mumbai', ' MUMBAI ', 'mumbai', 'Pune'], ['Mumbai'])).toEqual(['Mumbai', ' MUMBAI ', 'mumbai']);
  });
  it('matches a venue written before the city, but not a different city', () => {
    expect(found(['Dadar, Mumbai', 'Navi Mumbai', 'Pimpri-Chinchwad'], ['Mumbai'])).toEqual(['Dadar, Mumbai']);
  });
  it('matches the district and renamed cities', () => {
    expect(found(['Pune'], ['Baramati', 'Pune District'])).toEqual(['Pune']);
    expect(found(['Aurangabad'], ['Chhatrapati Sambhajinagar'])).toEqual(['Aurangabad']);
  });
  it('matches a meet in the big city next door', () => {
    expect(found(['Mumbai', 'Pune'], ['vasai', 'virar', 'mumbai', 'bombay'])).toEqual(['Mumbai']);
  });
  it('returns everything without a name, and survives a missing place', () => {
    expect(competitionsIn([{ place: 'Pune' }, {}], undefined)).toHaveLength(2);
    expect(competitionsIn([{}], ['Pune'])).toEqual([]);
    expect(competitionsIn(null, ['Pune'])).toEqual([]);
  });
});

it('placesOf lists each place once, sorted', () => {
  expect(placesOf(at('Pune', 'mumbai', 'Mumbai ', undefined))).toEqual(['mumbai', 'Pune']);
});
