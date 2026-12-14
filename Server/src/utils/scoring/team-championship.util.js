/**
 * Team Championship — how a squad's athletes add up to one team score.
 *
 * The superadmin sets the squad size per COMPETITION (`Competition.maxTeamSize`,
 * on the Create/Edit Competition form). It applies to every team in that meet,
 * and decides how many scores count:
 *
 *   4-player team → best 3 per apparatus
 *   6-player team → best 5 per apparatus
 *
 * Counted PER APPARATUS, then summed. Pole and Rope are separate events on
 * separate score sheets, so "the best five" across both would let one strong
 * apparatus carry a squad that never fielded five on the other. Each apparatus
 * contributes its own best N, and the team total is the sum of those subtotals.
 *
 * Pure functions over plain data — no repository, no request. The admin
 * rankings and the public board both call this, so the two cannot disagree
 * about which scores were dropped.
 *
 * @module utils/scoring/team-championship.util
 */

const { rankByScore } = require('./ranking.util');
const { apparatusKey } = require('../../config/cop-rules');

/** The squad sizes a competition may set, and how many scores each counts. */
const TEAM_SIZE_COUNTED = Object.freeze({ 4: 3, 6: 5 });
const TEAM_SIZES = Object.freeze(Object.keys(TEAM_SIZE_COUNTED).map(Number));

/**
 * Competitions saved before the size existed carry none. Five is what this
 * code base always documented as the team rule ("sum of top 5"), so their teams
 * are read as 6-player squads rather than having every score counted.
 */
const DEFAULT_TEAM_SIZE = 6;

/**
 * @param {*} value - a stored or submitted `maxTeamSize`
 * @returns {boolean}
 */
function isValidTeamSize(value) {
  return TEAM_SIZES.includes(Number(value));
}

/**
 * The competition's size, or the legacy default when it sets none.
 * @param {*} maxTeamSize
 * @returns {number}
 */
function effectiveTeamSize(maxTeamSize) {
  return isValidTeamSize(maxTeamSize) ? Number(maxTeamSize) : DEFAULT_TEAM_SIZE;
}

/**
 * How many scores count per apparatus for a squad of this size.
 * @param {*} maxTeamSize
 * @returns {number}
 */
function countedScoresFor(maxTeamSize) {
  return TEAM_SIZE_COUNTED[effectiveTeamSize(maxTeamSize)];
}

/**
 * How many athletes a squad already fields in one category.
 *
 * The squad cap is `maxTeamSize` per gender + age group. The athlete being
 * written is left out, so re-posting someone (a move between age groups goes
 * through the same write) is not blocked by their own existing place.
 *
 * @param {Array<{player?: *, gender?: string, ageGroup?: string}>} entries - `registeredTeams[].players`
 * @param {string} gender
 * @param {string} ageGroup
 * @param {*} [excludePlayerId]
 * @returns {number}
 */
function entriesInCategory(entries, gender, ageGroup, excludePlayerId = null) {
  const exclude = excludePlayerId == null ? null : String(excludePlayerId);
  return (entries || []).filter((entry) =>
    entry.gender === gender
    && entry.ageGroup === ageGroup
    && !(exclude && entry.player && String(entry.player._id || entry.player) === exclude)
  ).length;
}

/**
 * Is there room for one more athlete in this category? A competition with no
 * size set (saved before the field existed) does not cap its teams.
 *
 * @param {*} maxTeamSize
 * @param {Object[]} entries
 * @param {string} gender
 * @param {string} ageGroup
 * @param {*} [excludePlayerId]
 * @returns {boolean}
 */
function hasRoomInSquad(maxTeamSize, entries, gender, ageGroup, excludePlayerId = null) {
  if (!isValidTeamSize(maxTeamSize)) return true;
  return entriesInCategory(entries, gender, ageGroup, excludePlayerId) < Number(maxTeamSize);
}

/** Sums carry three decimals, like every final score (COP base scores, e.g. 9.225). */
const round3 = (n) => Number((Number(n) || 0).toFixed(3));
/** The Overall Team Championship is shown and ranked on two decimals (user rule 2026-12-14). */
const round2 = (n) => Number((Number(n) || 0).toFixed(2));

/**
 * One team's championship score.
 *
 * @param {Object} team
 * @param {*} [team.maxTeamSize]
 * @param {Array<{playerId?: *, playerName?: string, apparatus?: string, finalScore?: number}>} team.performances
 * @returns {{
 *   teamSize: number,
 *   countedPerApparatus: number,
 *   totalScore: number,
 *   apparatus: Array<{apparatus: string, subtotal: number, counted: Object[], dropped: Object[]}>
 * }}
 */
function scoreTeam(team) {
  const teamSize = effectiveTeamSize(team?.maxTeamSize);
  const counted = countedScoresFor(teamSize);

  const byApparatus = new Map();
  for (const performance of team?.performances || []) {
    const key = apparatusKey(performance.apparatus);
    if (!byApparatus.has(key)) byApparatus.set(key, []);
    byApparatus.get(key).push({ ...performance, apparatus: key, finalScore: round3(performance.finalScore) });
  }

  const apparatus = [...byApparatus.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, performances]) => {
      const sorted = [...performances].sort((a, b) => b.finalScore - a.finalScore);
      const kept = sorted.slice(0, counted);
      return {
        apparatus: name,
        subtotal: round3(kept.reduce((sum, p) => sum + p.finalScore, 0)),
        counted: kept,
        dropped: sorted.slice(counted),
      };
    });

  return {
    teamSize,
    countedPerApparatus: counted,
    totalScore: round3(apparatus.reduce((sum, a) => sum + a.subtotal, 0)),
    apparatus,
  };
}

/**
 * Score and place every team in one category.
 *
 * Teams level on the total share a placing — the individual tie-break rules
 * describe one athlete's performance and have no team equivalent (see
 * `calculateTeamRankings` in ranking.util.js).
 *
 * @param {Array<{maxTeamSize?: *, performances: Object[]}>} teams - other properties are carried through
 * @returns {Array<Object>} each team plus the `scoreTeam` fields and `rank`, best first
 */
function rankTeamChampionship(teams) {
  const scored = (teams || []).map((team) => ({ ...team, ...scoreTeam(team) }));
  return rankByScore(scored, (team) => team.totalScore);
}

/**
 * Overall Team Championship (user rule 2026-12-12): one standing per GENDER
 * across every age group the meet runs for it.
 *
 * A "slot" is one age group × one apparatus that gender competes on. Each slot
 * counts the team's best N (3 of a 4-player team, 5 of a 6-player team), the
 * same counting as `scoreTeam`; the team total is the sum over every slot.
 *
 * Completion comes first: a team with at least N published, non-absent scores
 * in EVERY slot is complete, and every complete team ranks above every short
 * one. An age group the team never entered is a gap; so is an absent athlete.
 * Within each tier, teams rank on the total, level totals sharing a placing.
 *
 * @param {Array<{maxTeamSize?: *, performances: Array<{ageGroup: string, apparatus: string, finalScore: number, isAbsent?: boolean}>}>} teams
 * @param {{ageGroups: string[], apparatus: string[]}} slots - the meet's age groups for the gender, and its apparatus
 * @returns {Array<Object>} each team plus teamSize, countedPerApparatus, totalScore,
 *   ageGroups[{ageGroup, subtotal, apparatus}], gaps[{ageGroup, apparatus, have, need}],
 *   complete and rank — complete teams first
 */
function rankOverallTeamChampionship(teams, { ageGroups = [], apparatus = [] } = {}) {
  const wanted = [...new Set(apparatus.map(apparatusKey))];
  const scored = (teams || []).map((team) => {
    const teamSize = effectiveTeamSize(team?.maxTeamSize);
    const need = countedScoresFor(teamSize);
    const performances = (team?.performances || []).filter((p) => !p.isAbsent && wanted.includes(apparatusKey(p.apparatus)));
    const gaps = [];
    const groups = ageGroups.map((ageGroup) => {
      const group = scoreTeam({ maxTeamSize: teamSize, performances: performances.filter((p) => p.ageGroup === ageGroup) });
      for (const key of wanted) {
        const have = group.apparatus.find((a) => a.apparatus === key)?.counted.length || 0;
        if (have < need) gaps.push({ ageGroup, apparatus: key, have, need });
      }
      return { ageGroup, subtotal: group.totalScore, apparatus: group.apparatus };
    });
    const { performances: _drop, ...rest } = team;
    return {
      ...rest,
      teamSize,
      countedPerApparatus: need,
      totalScore: round2(groups.reduce((sum, g) => sum + g.subtotal, 0)),
      ageGroups: groups,
      gaps,
      // A meet with no age groups or apparatus for the gender has no slots, so nobody is complete.
      complete: ageGroups.length > 0 && wanted.length > 0 && gaps.length === 0,
    };
  });

  const complete = rankByScore(scored.filter((t) => t.complete), (t) => t.totalScore);
  const short = rankByScore(scored.filter((t) => !t.complete), (t) => t.totalScore)
    .map((t) => ({ ...t, rank: t.rank + complete.length }));
  return [...complete, ...short];
}

module.exports = {
  rankOverallTeamChampionship,
  TEAM_SIZES,
  TEAM_SIZE_COUNTED,
  DEFAULT_TEAM_SIZE,
  isValidTeamSize,
  effectiveTeamSize,
  countedScoresFor,
  entriesInCategory,
  hasRoomInSquad,
  scoreTeam,
  rankTeamChampionship,
};
