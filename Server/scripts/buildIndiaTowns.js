/**
 * Rebuilds src/services/competition/india-towns.json, the list "competitions
 * near me" uses. Only needed to refresh the data:
 *
 *   1. Download and unzip, into two folders (both hold an IN.txt):
 *      https://download.geonames.org/export/dump/IN.zip
 *      https://download.geonames.org/export/dump/alternatenames/IN.zip
 *   2. node scripts/buildIndiaTowns.js <towns IN.txt> <alternate names IN.txt>
 *
 * GeoNames data is CC BY 4.0: the chooser screens must keep crediting it.
 */

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '../src/services/competition/india-towns.json');
const MIN_POPULATION = 15_000;
// Well-known places GeoNames lists with no population, or not at all.
const EXTRA = [
  ['Andheri', 19.119, 72.847],
  ['Bandra', 19.06, 72.836],
  ['Dadar', 19.018, 72.843],
  ['Goregaon', 19.165, 72.849],
  ['Vile Parle', 19.1, 72.844],
  ['Mulund', 19.172, 72.956],
  ['Vashi', 19.077, 72.998],
  ['Mira Road', 19.281, 72.856],
  ['Vasai', 19.383, 72.828, 'vasai-virar', 'vasai virar'],
  ['Nalasopara', 19.418, 72.819, 'nallasopara', 'nala sopara'],
  ['Pimpri-Chinchwad', 18.63, 73.8, 'pimpri chinchwad', 'pcmc'],
  ['Miraj', 16.824, 74.647],
  ['Gadchiroli', 20.185, 80.003],
  ['Margao', 15.274, 73.958, 'madgaon'],
  ['Oros', 16.115, 73.69, 'sindhudurg'],
];
// Spellings people type that the English names miss, by the town they mean.
const SPELLINGS = {
  Pune: ['poona'],
  Nashik: ['nasik'],
  Dombivali: ['dombivli'],
  Borivli: ['borivali'],
  Ahilyanagar: ['ahmednagar', 'ahmadnagar'],
  Alibag: ['raigad'],
  Ambarnath: ['ambernath'],
  Buldana: ['buldhana'],
  Vadodara: ['baroda'],
  Kochi: ['cochin'],
  // A state, but typed as a place; its capital is within reach of all of it.
  Panjim: ['goa', 'panaji'],
};

const round = (degrees) => Math.round(Number(degrees) * 1000) / 1000;
const isLatin = (name) => /^[a-z][a-z .'-]{2,}$/.test(name);

const readRows = (file) => fs.readFileSync(file, 'utf8').split('\n').map((line) => line.split('\t'));

// English names only (Bombay, Poona, Belgaum), by GeoNames id.
const englishNames = new Map();
for (const [, id, language, name] of readRows(process.argv[3])) {
  if (language !== 'en' || !isLatin(name.toLowerCase())) continue;
  englishNames.set(id, [...(englishNames.get(id) || []), name.toLowerCase()]);
}

const cities = readRows(process.argv[2])
  // P = populated place.
  .filter((f) => f[6] === 'P'
    && (Number(f[14]) >= MIN_POPULATION || ['PPLC', 'PPLA', 'PPLA2'].includes(f[7])))
  .sort((a, b) => Number(b[14]) - Number(a[14]))
  .map((f) => ({ town: f[2], lat: round(f[4]), lon: round(f[5]), aliases: [...(englishNames.get(f[0]) || []), ...(SPELLINGS[f[2]] || [])] }));
const extras = EXTRA.map(([town, lat, lon, ...aliases]) => ({ town, lat, lon, aliases }));
const towns = [...cities, ...extras];

// A name belongs to ONE town, the biggest: "Aurangabad" is the one in
// Maharashtra, not Bihar's. Real names are claimed before old spellings.
const owner = new Map();
const claim = (name, town) => { if (!owner.has(name)) owner.set(name, town); };
extras.forEach((t) => claim(t.town.toLowerCase(), t));
cities.forEach((t) => claim(t.town.toLowerCase(), t));
[...extras, ...cities].forEach((t) => t.aliases.forEach((name) => claim(name, t)));

const rows = towns.map((t) => [t.town, t.lat, t.lon,
  [...new Set([t.town.toLowerCase(), ...t.aliases])].filter((name) => owner.get(name) === t)]);
fs.writeFileSync(OUT, `[\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]\n`);
console.log(`${rows.length} towns written`);
