/**
 * One-off repair (user rule 2026-12-12): a time SHORT of 60 s no longer costs
 * a deduction — only time over 90 s does. Rows saved before the change still
 * carry the old under-60 deduction, and their finalScore was built from it.
 *
 * For every stored athlete row with 0 < time < 60 s and deduction > 0, this
 * sets deduction to 0 and rebuilds finalScore the way the server does:
 *   max(0, averageMarks - deduction - otherDeduction), 3 decimals.
 * Nothing else is touched (marks, slips, locks, otherDeduction stay).
 *
 * Dry run by default: lists every meet that has such rows, and for the chosen
 * meet every athlete with old → new final score, plus any new tie the change
 * creates and any tie-break already recorded in that category.
 *
 *   node scripts/fixUnder60TimeDeduction.js                       # list meets
 *   node scripts/fixUnder60TimeDeduction.js --competition <id>    # dry run, one meet
 *   node scripts/fixUnder60TimeDeduction.js --competition <id> --apply --backup <file>
 *
 * Writes go BY ROW _id (arrayFilters), never by array index.
 */
require('dotenv').config();
const fs = require('fs');
const mongoose = require('mongoose');

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const competitionId = arg('--competition');
const apply = process.argv.includes('--apply');
const backupPath = arg('--backup');

/** Seconds from the stored time ("MM:SS", "75", or a number), as the server reads it. */
function secondsOf(time) {
  if (time === null || time === undefined || time === '') return 0;
  if (typeof time === 'number') return time;
  const parts = String(time).split(':');
  if (parts.length === 2) return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
  return parseFloat(time) || 0;
}

const r3 = (n) => Number(Math.max(0, n).toFixed(3));
const newFinal = (ps) => r3((Number(ps.averageMarks) || 0) - (Number(ps.otherDeduction) || 0));
const needsFix = (ps) => {
  const s = secondsOf(ps.time);
  return s > 0 && s < 60 && (Number(ps.deduction) || 0) > 0;
};

async function main() {
  if (apply && (!competitionId || !backupPath)) {
    throw new Error('--apply needs --competition <id> and --backup <file>');
  }
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const scores = db.collection('scores');
  const comps = db.collection('competitions');

  // Every meet with rows to fix, so the scope is visible.
  const all = await scores.find({}, { projection: { competition: 1, playerScores: { time: 1, deduction: 1 } } }).toArray();
  const perMeet = new Map();
  for (const doc of all) {
    const n = (doc.playerScores || []).filter(needsFix).length;
    if (n) perMeet.set(String(doc.competition), (perMeet.get(String(doc.competition)) || 0) + n);
  }
  console.log('Meets with an under-60 deduction stored:');
  for (const [id, n] of perMeet) {
    const c = await comps.findOne({ _id: new mongoose.Types.ObjectId(id) }, { projection: { name: 1, startDate: 1 } });
    console.log(`  ${id}  ${n} row(s)  ${c ? c.name : '(unknown meet)'}`);
  }
  if (!perMeet.size) console.log('  none');
  if (!competitionId) return;

  const docs = await scores.find({ competition: new mongoose.Types.ObjectId(competitionId) }).toArray();
  const teamIds = [...new Set(docs.map((d) => String(d.teamId)))].map((id) => new mongoose.Types.ObjectId(id));
  const teams = new Map((await db.collection('teams').find({ _id: { $in: teamIds } }, { projection: { name: 1 } }).toArray())
    .map((t) => [String(t._id), t.name]));

  const changes = [];
  for (const doc of docs) {
    for (const ps of doc.playerScores || []) {
      if (!needsFix(ps)) continue;
      changes.push({
        scoreId: doc._id, rowId: ps._id,
        category: [doc.gender, doc.ageGroup, doc.competitionType, ps.apparatus].join(' | '),
        team: teams.get(String(doc.teamId)) || String(doc.teamId),
        player: ps.playerName, time: ps.time,
        deduction: ps.deduction, otherDeduction: ps.otherDeduction || 0,
        oldFinal: ps.finalScore, newFinal: newFinal(ps),
        before: ps,
      });
    }
  }

  console.log(`\n${changes.length} row(s) to fix in ${competitionId}:`);
  for (const c of changes) {
    console.log(`  ${c.category} · ${c.team} · ${c.player} · time ${c.time} · deduction ${c.deduction} → 0 · final ${c.oldFinal} → ${c.newFinal}`);
  }

  // Ties: a fixed row now level with another athlete in the same category.
  const finalsByCategory = new Map();
  for (const doc of docs) {
    for (const ps of doc.playerScores || []) {
      if (ps.isAbsent) continue;
      const key = [doc.gender, doc.ageGroup, doc.competitionType, ps.apparatus].join(' | ');
      const fixed = changes.find((c) => String(c.rowId) === String(ps._id));
      const list = finalsByCategory.get(key) || [];
      list.push({ id: String(ps._id), player: ps.playerName, final: fixed ? fixed.newFinal : ps.finalScore });
      finalsByCategory.set(key, list);
    }
  }
  const ties = [];
  for (const c of changes) {
    const level = (finalsByCategory.get(c.category) || []).filter((r) => r.id !== String(c.rowId) && r.final === c.newFinal);
    if (level.length) ties.push(`  ${c.category}: ${c.player} ${c.newFinal} = ${level.map((r) => r.player).join(', ')}`);
  }
  console.log(ties.length ? `\nNew ties:\n${ties.join('\n')}` : '\nNew ties: none');
  const recorded = docs.filter((d) => d.tieBreakResolution && Object.keys(d.tieBreakResolution).length
    && changes.some((c) => String(c.scoreId) === String(d._id)));
  const draws = await db.collection('tiebreakdraws').countDocuments({ competition: new mongoose.Types.ObjectId(competitionId) }).catch(() => 0);
  console.log(`Tie-breaks recorded on affected sheets: ${recorded.length}; lucky draws recorded for this meet: ${draws}`);

  if (!apply) { console.log('\nDry run — nothing written.'); return; }

  fs.writeFileSync(backupPath, JSON.stringify(changes.map(({ scoreId, rowId, before }) => ({ scoreId, rowId, before })), null, 1));
  console.log(`\nBackup of ${changes.length} row(s) written to ${backupPath}`);
  let written = 0;
  for (const c of changes) {
    const res = await scores.updateOne(
      { _id: c.scoreId },
      { $set: { 'playerScores.$[ps].deduction': 0, 'playerScores.$[ps].finalScore': c.newFinal } },
      { arrayFilters: [{ 'ps._id': c.rowId, 'ps.deduction': c.deduction }] },
    );
    written += res.matchedCount;
  }
  // Re-read, not modifiedCount: count rows that now hold the new values.
  let verified = 0;
  for (const c of changes) {
    const d = await scores.findOne({ _id: c.scoreId }, { projection: { playerScores: 1 } });
    const ps = (d.playerScores || []).find((r) => String(r._id) === String(c.rowId));
    if (ps && Number(ps.deduction) === 0 && ps.finalScore === c.newFinal) verified += 1;
  }
  console.log(`Applied: ${written} sheet update(s); verified ${verified} of ${changes.length} row(s).`);
}

main()
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
