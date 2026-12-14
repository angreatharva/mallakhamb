import { useState } from 'react';
import PropTypes from 'prop-types';
import { ChevronDown, Users } from 'lucide-react';
import { RankBadge } from './PlayerRankingBoard';
import { Tag } from '@/components/ui';
import { ageGroupLabel } from '@/hooks/useAgeGroups';

/**
 * The Overall Team Championship for one gender: every age group, complete
 * teams first (user rule 2026-12-12).
 *
 * Everything comes from `GET /api/public/overall-team-championship` — rank,
 * totals, completeness and gaps. Nothing is summed or re-ranked here; the rule
 * lives in Server/src/utils/scoring/team-championship.util.js.
 */

// Two decimals on this board (user rule 2026-12-14); the server ranks on the same rounding.
const fmt = (value) => (Number.isFinite(Number(value)) ? Number(value).toFixed(2) : '0.00');
const shortApparatus = (name) => String(name || '').replace(' Mallakhamb', '');

const TeamCard = ({ team, competition }) => {
  const [open, setOpen] = useState(team.complete && team.rank <= 3);
  const panelId = `overall-breakdown-${team.teamId}`;
  const gapCount = team.gaps?.length || 0;

  return (
    <article className="sb-card" data-place={team.complete && team.rank <= 3 ? team.rank : undefined}>
      <button type="button" onClick={() => setOpen((v) => !v)}
        aria-expanded={open} aria-controls={panelId}
        className="sb-team__toggle">
        <RankBadge rank={team.rank} compact />
        <div className="flex-1 min-w-0 grid gap-1">
          <p className="sb-card__name">{team.teamName || 'Unknown Team'}</p>
          {/* Plain text, not a Tag: a Tag does not wrap and ran into the total on phones. */}
          <p className={`sb-card__meta font-bold ${team.complete ? 'text-success-fg' : 'text-warning-fg'}`}>
            {team.complete ? 'Complete' : `Short in ${gapCount} ${gapCount === 1 ? 'place' : 'places'}`}
          </p>
          <p className="sb-card__meta">
            {team.teamSize}-player team · best {team.countedPerApparatus} per age group &amp; apparatus
          </p>
        </div>
        <div className="sb-card__total">
          <p className="sb-card__score type-num-m">{fmt(team.totalScore)}</p>
          <p className="sb-card__score-label type-tag">Team total</p>
        </div>
        <ChevronDown className="sb-team__chevron" aria-hidden="true" />
      </button>

      {open && (
        <div id={panelId} className="sb-team__body ui-fade-in">
          {gapCount > 0 && (
            <div className="sb-app">
              <div className="sb-app__head">
                <span className="sb-app__name">Missing places</span>
              </div>
              <ul className="sb-app__list" aria-label="Missing places">
              {team.gaps.map((g) => (
                <li key={`${g.ageGroup}-${g.apparatus}`} className="sb-line">
                  <span className="min-w-0 truncate">{ageGroupLabel(g.ageGroup, competition)} · {shortApparatus(g.apparatus)}</span>
                  <span className="sb-line__score">{g.have} of {g.need}</span>
                </li>
              ))}
              </ul>
            </div>
          )}
          {(team.ageGroups || []).filter((g) => g.apparatus?.length).map((group) => (
            <div key={group.ageGroup} className="sb-app">
              <div className="sb-app__head">
                <span className="sb-app__name">{ageGroupLabel(group.ageGroup, competition)}</span>
                <span className="sb-app__sub">{fmt(group.subtotal)}</span>
              </div>
              {group.apparatus.map((app) => (
                <ul key={app.apparatus} className="sb-app__list" aria-label={`${ageGroupLabel(group.ageGroup, competition)} ${shortApparatus(app.apparatus)}`}>
                  <li className="sb-line"><span className="min-w-0 truncate type-tag">{shortApparatus(app.apparatus)}</span><span className="sb-line__score">{fmt(app.subtotal)}</span></li>
                  {app.counted.map((p, i) => (
                    <li key={`c-${p.playerId || i}`} className="sb-line">
                      <span className="min-w-0 truncate">{p.playerName || 'Unknown athlete'}</span>
                      <span className="sb-line__score">{fmt(p.finalScore)}</span>
                    </li>
                  ))}
                  {app.dropped.map((p, i) => (
                    <li key={`d-${p.playerId || i}`} className="sb-line sb-line--dropped">
                      <span className="min-w-0 truncate">{p.playerName || 'Unknown athlete'}</span>
                      <span className="sb-line__score">{fmt(p.finalScore)}</span>
                    </li>
                  ))}
                </ul>
              ))}
            </div>
          ))}
        </div>
      )}
    </article>
  );
};
TeamCard.propTypes = { team: PropTypes.object.isRequired, competition: PropTypes.object };

const OverallTeamChampionshipBoard = ({ teams = [], provisional = false, competition = null }) => {
  if (!teams.length) return null;
  const firstShort = teams.findIndex((t) => !t.complete);
  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-2 px-1 m-0 type-tag text-fg-muted">
        <Users className="w-3.5 h-3.5" aria-hidden="true" />
        {teams.length} {teams.length === 1 ? 'team' : 'teams'} ranked
        {provisional && <Tag tone="info">Provisional — scoring in progress</Tag>}
      </p>
      {teams.map((team, i) => (
        <div key={team.teamId} className="space-y-3">
          {/* Only when some team is complete: above the first team it would read as nonsense. */}
          {i === firstShort && firstShort > 0 && (
            <p className="type-tag text-fg-muted m-0 px-1 pt-2 border-t border-line" role="separator">
              Short teams — ranked below every complete team
            </p>
          )}
          <TeamCard team={team} competition={competition} />
        </div>
      ))}
    </div>
  );
};
OverallTeamChampionshipBoard.propTypes = {
  teams: PropTypes.array,
  provisional: PropTypes.bool,
  competition: PropTypes.object,
};

export default OverallTeamChampionshipBoard;
