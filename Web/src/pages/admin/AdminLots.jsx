import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Shuffle, Filter, Users, ChevronDown, ChevronRight, Save, Trophy, Info, Download } from 'lucide-react';
import toast from 'react-hot-toast';
import { superAdminAPI } from '@/services/api';
import { adminLotsAPI, superAdminLotsAPI } from '@/services/ordering/lots.api';
import { useRouteContext } from '../../contexts/RouteContext';
import { useCompetition } from '../../contexts/CompetitionContext';
import { useAgeGroups, withAllAges, typesForAgeGroup, ageGroupLabel } from '../../hooks/useAgeGroups';
import Dropdown from '@/components/auth/Dropdown';
import ConfirmDialog from '@/components/auth/ConfirmDialog';
import SortableList from '@/components/ordering/SortableList';
import { Button, SearchField } from '@/components/ui';
import { blobErrorMessage, fileNameOf, saveBlob } from '@/services/certificates.api';
import { matchesSearch } from '@/utils/ui/search';
import { logger } from '@/infrastructure/logger';
import { FG, alpha } from '../../styles/tokens';
import { DarkCard, EmptyState } from '@/components/admin/AdminKit';

const GENDER_OPTIONS = [
  { value: 'Male', label: 'Male' },
  { value: 'Female', label: 'Female' },
];

const COMPETITION_TYPE_OPTIONS = [
  { value: 'competition_1', label: 'Competition I — Team' },
  { value: 'competition_2', label: 'Competition II — Individual' },
  { value: 'competition_3', label: 'Competition III — Apparatus' },
];

const LotBadge = ({ lotNo, position }) => (
  <span
    className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-sm font-black flex-shrink-0"
    style={{
      background: lotNo ? `${alpha('rgb(var(--accent))', 0x20)}` : 'rgb(var(--ink) / 0.06)',
      color: lotNo ? FG.brand : 'var(--fg-muted)',
    }}
    // The drawn lot and the running position diverge as soon as anyone drags a
    // row, so the badge shows the LOT (a matter of record) and the tooltip the
    // current running position.
    title={lotNo ? `Lot ${lotNo} · runs ${position + 1}` : `Runs ${position + 1} · no lot drawn`}
  >
    {lotNo ?? position + 1}
  </span>
);

/**
 * Lot draw and running order — the admin / superadmin screen.
 *
 * Rendered as the `lots` tab of UnifiedDashboard for both roles, so it reads
 * its role from RouteContext exactly like AdminTeams does rather than taking a
 * prop.
 *
 * Two things happen here and they are deliberately separate:
 *  - **Draw Lots** randomises the order server-side and stamps lot numbers.
 *    This is the official draw and only an admin can run it.
 *  - **Dragging** rewrites the running order without touching the drawn lot
 *    numbers, so a team moved for a legitimate reason still shows the lot it
 *    drew.
 *
 * Every save broadcasts to the panel's judges over Socket.IO, so a change made
 * here appears on the Senior Judge's and every judge's tablet immediately.
 */
const AdminLots = () => {
  const { routePrefix } = useRouteContext();
  const { currentCompetition } = useCompetition();
  const isSuperAdmin = routePrefix === '/superadmin';
  const lotsAPI = isSuperAdmin ? superAdminLotsAPI : adminLotsAPI;

  const [competitions, setCompetitions] = useState([]);
  const [selectedCompetition, setSelectedCompetition] = useState(null);
  const [selectedGender, setSelectedGender] = useState(null);
  const [selectedAgeGroup, setSelectedAgeGroup] = useState(null);
  const [selectedCompetitionType, setSelectedCompetitionType] = useState(null);

  const [roster, setRoster] = useState(null);
  const [teams, setTeams] = useState([]);
  // The team search over the running order. While it holds text the list is a
  // subset, so dragging pauses: a partial list must never be saved as the order.
  const [teamQuery, setTeamQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [expandedTeamId, setExpandedTeamId] = useState(null);
  const [showDrawConfirm, setShowDrawConfirm] = useState(false);

  /**
   * The order as of the last pointer move.
   *
   * `onCommit` fires from framer-motion's drag-end, which can land in the same
   * tick as the final `onReorder` — before React has re-rendered and rebuilt
   * the callback closure. Reading `teams` there would then persist the
   * second-to-last arrangement, silently dropping the final move. The ref is
   * always current.
   */
  const teamsRef = useRef([]);
  const setTeamsTracked = useCallback((next) => {
    teamsRef.current = next;
    setTeams(next);
  }, []);

  /*
   * A final (Competition II / III) runs PLAYER-wise (owner, 2026-11-17): one
   * list of every finalist, whatever the team, tracked the same way.
   */
  const [athletes, setAthletes] = useState([]);
  const athletesRef = useRef([]);
  const setAthletesTracked = useCallback((next) => {
    athletesRef.current = next;
    setAthletes(next);
  }, []);
  const applyRoster = useCallback((data) => {
    setRoster(data);
    setTeamsTracked(data?.teams || []);
    setAthletesTracked(data?.athletes || []);
  }, [setTeamsTracked, setAthletesTracked]);

  const activeCompetitionId = isSuperAdmin ? selectedCompetition?.value : currentCompetition?._id;
  const activeCompetition = isSuperAdmin
    ? competitions.find((c) => c._id === selectedCompetition?.value)
    : currentCompetition;

  // The meet's own age groups, as on the Scores tab.
  const availableAgeGroups = useAgeGroups(
    selectedGender?.value || 'Male',
    isSuperAdmin ? activeCompetition : null
  );

  // Only the competition types this meet runs: a Competition-I-only meet used
  // to offer II and III as well, each an empty category to draw.
  const competitionTypeOptions = useMemo(() => {
    const offered = activeCompetition?.competitionTypes;
    if (!offered?.length) return COMPETITION_TYPE_OPTIONS;
    return COMPETITION_TYPE_OPTIONS.filter((option) => offered.includes(option.value));
  }, [activeCompetition]);

  // A type the newly chosen meet does not run cannot stay selected.
  useEffect(() => {
    if (selectedCompetitionType && !competitionTypeOptions.some((o) => o.value === selectedCompetitionType.value)) {
      setSelectedCompetitionType(null);
    }
  }, [competitionTypeOptions, selectedCompetitionType]);

  const filtersComplete = !!(activeCompetitionId && selectedGender && selectedAgeGroup && selectedCompetitionType);

  const categoryParams = useMemo(() => {
    if (!filtersComplete) return null;
    return {
      competitionId: activeCompetitionId,
      gender: selectedGender.value,
      ageGroup: selectedAgeGroup.value,
      competitionType: selectedCompetitionType.value,
    };
  }, [filtersComplete, activeCompetitionId, selectedGender, selectedAgeGroup, selectedCompetitionType]);

  useEffect(() => {
    if (!isSuperAdmin) return;
    superAdminAPI.getAllCompetitions()
      .then((res) => {
        const responseData = res.data.data || res.data;
        setCompetitions(Array.isArray(responseData) ? responseData : (responseData.competitions || []));
      })
      .catch(() => toast.error('Failed to load competitions'));
  }, [isSuperAdmin]);

  useEffect(() => { setSelectedAgeGroup(null); }, [selectedGender]);

  const fetchRoster = useCallback(async () => {
    if (!categoryParams) { applyRoster(null); return; }
    setLoading(true);
    try {
      const response = await lotsAPI.getOrder(categoryParams);
      applyRoster(response.data?.data || null);
      setExpandedTeamId(null);
    } catch (error) {
      logger.error('Failed to load running order:', error);
      toast.error(error.response?.data?.error?.message || 'Failed to load running order');
      applyRoster(null);
    } finally {
      setLoading(false);
    }
  }, [categoryParams, lotsAPI, applyRoster]);

  useEffect(() => { fetchRoster(); }, [fetchRoster]);

  const [downloading, setDownloading] = useState(false);
  /** Every category's lots of this meet, one Excel each, in a ZIP. */
  const handleDownloadAll = async () => {
    if (!activeCompetitionId) return;
    setDownloading(true);
    try {
      const res = await lotsAPI.exportZip(isSuperAdmin ? { competitionId: activeCompetitionId } : {});
      saveBlob(res.data, fileNameOf(res, `lots-${activeCompetition?.name || 'competition'}.zip`));
    } catch (e) {
      toast.error(await blobErrorMessage(e, 'Could not download the lots'));
    } finally {
      setDownloading(false);
    }
  };

  const handleDrawLots = async () => {
    if (!categoryParams) return;
    setSaving(true);
    try {
      const response = await lotsAPI.drawLots({ ...categoryParams, includePlayers: true });
      const data = response.data?.data || null;
      applyRoster(data);
      toast.success(data?.playerWise
        ? `Lots drawn for ${data?.athletes?.length || 0} finalists`
        : `Lots drawn for ${data?.teams?.length || 0} teams`);
    } catch (error) {
      logger.error('Failed to draw lots:', error);
      toast.error(error.response?.data?.error?.message || 'Failed to draw lots');
    } finally {
      setSaving(false);
    }
  };

  const persistTeamOrder = async (nextTeams) => {
    if (!categoryParams) return;
    setSaving(true);
    try {
      await lotsAPI.setTeamOrder({ ...categoryParams, teamIds: nextTeams.map((t) => String(t._id)) });
      toast.success('Team order saved');
    } catch (error) {
      logger.error('Failed to save team order:', error);
      toast.error(error.response?.data?.error?.message || 'Failed to save team order');
      // Re-read rather than keep the optimistic order: if the save was rejected
      // the judges are still looking at the previous order, and leaving this
      // screen showing the new one is how two people end up disagreeing about
      // who performs next.
      fetchRoster();
    } finally {
      setSaving(false);
    }
  };

  const persistPlayerOrder = async (teamId, nextPlayers) => {
    if (!categoryParams) return;
    setSaving(true);
    try {
      await lotsAPI.setPlayerOrder({
        ...categoryParams,
        teamId: String(teamId),
        playerIds: nextPlayers.map((p) => String(p._id)),
      });
      toast.success('Athlete order saved');
    } catch (error) {
      logger.error('Failed to save athlete order:', error);
      toast.error(error.response?.data?.error?.message || 'Failed to save athlete order');
      fetchRoster();
    } finally {
      setSaving(false);
    }
  };

  /** A final's whole order: every finalist, no team. */
  const persistAthleteOrder = async (nextAthletes) => {
    if (!categoryParams) return;
    setSaving(true);
    try {
      await lotsAPI.setPlayerOrder({ ...categoryParams, playerIds: nextAthletes.map((a) => String(a._id)) });
      toast.success('Running order saved');
    } catch (error) {
      logger.error('Failed to save running order:', error);
      toast.error(error.response?.data?.error?.message || 'Failed to save running order');
      fetchRoster();
    } finally {
      setSaving(false);
    }
  };

  const handlePlayersReorder = (teamId, nextPlayers) => {
    const next = teamsRef.current.map((t) =>
      (String(t._id) === String(teamId) ? { ...t, players: nextPlayers } : t)
    );
    setTeamsTracked(next);
  };

  /** Read the athlete order straight off the ref — see the note on teamsRef. */
  const currentPlayersOf = (teamId) =>
    teamsRef.current.find((t) => String(t._id) === String(teamId))?.players || [];

  const competitionOptions = competitions.map((c) => ({
    value: c._id,
    label: `${c.name}${c.year ? ` (${c.year})` : ''}${c.place ? ` — ${c.place}` : ''}`,
  }));

  const playerWise = !!roster?.playerWise;
  const hasLots = playerWise ? athletes.some((a) => a.lotNo != null) : teams.some((t) => t.lotNo != null);

  return (
    <div className="space-y-6">
      <ConfirmDialog
        isOpen={showDrawConfirm}
        onClose={() => setShowDrawConfirm(false)}
        onConfirm={handleDrawLots}
        title={hasLots ? 'Redraw Lots' : 'Draw Lots'}
        message={hasLots
          ? 'This replaces the existing lot numbers and the current running order for this category, including any sequence the Senior Judge or Scorer has set.\n\nContinue?'
          : playerWise
            ? 'Randomly draw lot numbers for every finalist in this category, as one list whatever their team.\n\nContinue?'
            : 'Randomly draw lot numbers for every submitted team in this category, and for the athletes inside each team.\n\nContinue?'}
        confirmText={hasLots ? 'Redraw' : 'Draw Lots'}
        cancelText="Cancel"
        variant={hasLots ? 'danger' : 'default'}
      />

      <DarkCard className="p-6">
        <p className="type-tag mb-1 text-accent-fg">
          Lots &amp; Running Order
        </p>
        <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
          <h2 className="type-display-m text-fg m-0">Draw Lots</h2>
          <Button variant="line" icon={Download} onClick={handleDownloadAll} disabled={!activeCompetitionId || downloading}>
            {downloading ? 'Preparing…' : 'Download all lots (ZIP)'}
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          {isSuperAdmin && (
            <div className="lg:col-span-4">
              <label className="block type-tag mb-2 text-accent-fg">
                Competition <span className="text-danger-fg">*</span>
              </label>
              <Dropdown searchable options={competitionOptions} value={selectedCompetition} onChange={setSelectedCompetition}
                placeholder="Select a competition first" />
            </div>
          )}
          <div>
            <label className="block type-tag mb-2 text-accent-fg">Gender</label>
            <Dropdown options={GENDER_OPTIONS} value={selectedGender} onChange={setSelectedGender} placeholder="Select gender" />
          </div>
          <div>
            <label className="block type-tag mb-2 text-accent-fg">Age Group</label>
            <Dropdown options={withAllAges(availableAgeGroups, activeCompetition)} value={selectedAgeGroup} onChange={setSelectedAgeGroup}
              placeholder="Select age group" disabled={!selectedGender} />
          </div>
          <div className="md:col-span-2">
            <label className="block type-tag mb-2 text-accent-fg">Competition</label>
            <Dropdown options={typesForAgeGroup(competitionTypeOptions, selectedAgeGroup, activeCompetition)} value={selectedCompetitionType} onChange={setSelectedCompetitionType}
              placeholder="Select competition type" />
          </div>
        </div>

        {!filtersComplete ? (
          <EmptyState icon={Filter} title="Select a category"
            desc={isSuperAdmin
              ? 'Choose competition, gender, age group and competition type to draw or edit its running order.'
              : 'Choose gender, age group and competition type to draw or edit its running order.'} />
        ) : loading ? (
          <div className="flex items-center justify-center py-12 gap-3">
            <div className="w-5 h-5 border-2 border-ink/10 rounded-full animate-spin border-t-accent"/>
            <span className="text-fg-muted text-sm">Loading running order…</span>
          </div>
        ) : playerWise && athletes.length === 0 ? (
          <EmptyState icon={Trophy} title="No finalists yet"
            desc="Nobody is entered in this final yet. Finalize it on the Finals tab first, then draw its running order." />
        ) : teams.length === 0 ? (
          <EmptyState icon={Trophy} title="No submitted teams"
            desc="No coach has submitted a team for this category yet, so there is nothing to draw." />
        ) : playerWise ? (
          <div className="space-y-4" data-testid="final-running-order">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border bg-surface-sunken border-line">
              <div className="text-sm">
                <p className="text-ink font-bold">
                  {athletes.length} finalist{athletes.length !== 1 ? 's' : ''} in running order
                </p>
                <p className="text-fg-muted text-xs mt-0.5">
                  {roster?.lotsDrawnAt
                    ? `Lots drawn ${new Date(roster.lotsDrawnAt).toLocaleString()}${roster.lotsDrawnByName ? ` by ${roster.lotsDrawnByName}` : ''}`
                    : 'No lots drawn yet'}
                  {roster?.updatedByName && roster?.updatedByRole
                    ? ` · last changed by ${roster.updatedByName} (${roster.updatedByRole})`
                    : ''}
                </p>
              </div>
              <button onClick={() => setShowDrawConfirm(true)} disabled={saving} className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-sm text-ink min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed bg-accent text-on-accent">
                <Shuffle className="w-4 h-4" />
                {hasLots ? 'Redraw Lots' : 'Draw Lots'}
              </button>
            </div>

            <div className="flex items-start gap-2 text-xs text-fg-muted px-1">
              <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
              <p>
                A final runs player by player, not team by team. Drag by the grip to change who performs when;
                lot numbers stay with the athlete who drew them. Every change is pushed live to the judges of this panel.
              </p>
            </div>

            <SearchField
              value={teamQuery}
              onChange={setTeamQuery}
              placeholder="Search finalists or teams…"
              label="Search finalists"
            />
            {teamQuery && (
              <p className="text-xs text-fg-muted px-1 m-0">Clear the search to drag finalists into a new order.</p>
            )}

            <SortableList
              items={teamQuery ? athletes.filter((a) => matchesSearch(teamQuery, a.name, a.team?.name)) : athletes}
              emptyMessage={`No finalists match "${teamQuery}".`}
              getKey={(athlete) => String(athlete._id)}
              onReorder={setAthletesTracked}
              onCommit={() => persistAthleteOrder(athletesRef.current)}
              accent={'rgb(var(--accent))'}
              disabled={Boolean(teamQuery)}
              renderItem={(athlete, index) => (
                <div className="flex items-center gap-3">
                  <LotBadge lotNo={athlete.lotNo} position={teamQuery ? athletes.indexOf(athlete) : index} />
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-ink text-sm truncate">{athlete.name}</p>
                    <p className="text-xs text-fg-muted truncate">
                      {athlete.team?.name || 'Team'} · {ageGroupLabel(athlete.ageGroup)}
                    </p>
                  </div>
                </div>
              )}
            />

            <div className="flex items-center justify-end gap-3 pt-2">
              {saving && <span className="text-xs text-fg-muted">Saving…</span>}
              <button onClick={() => persistAthleteOrder(athletesRef.current)} disabled={saving} className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-sm text-ink min-h-[44px] disabled:opacity-50 bg-accent text-on-accent">
                <Save className="w-4 h-4" /> Save Order
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border bg-surface-sunken border-line">
              <div className="text-sm">
                <p className="text-ink font-bold">
                  {teams.length} team{teams.length !== 1 ? 's' : ''} in running order
                </p>
                <p className="text-fg-muted text-xs mt-0.5">
                  {roster?.lotsDrawnAt
                    ? `Lots drawn ${new Date(roster.lotsDrawnAt).toLocaleString()}${roster.lotsDrawnByName ? ` by ${roster.lotsDrawnByName}` : ''}`
                    : 'No lots drawn yet'}
                  {roster?.updatedByName && roster?.updatedByRole
                    ? ` · last changed by ${roster.updatedByName} (${roster.updatedByRole})`
                    : ''}
                </p>
              </div>
              <button onClick={() => setShowDrawConfirm(true)} disabled={saving} className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-sm text-ink min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed bg-accent text-on-accent">
                <Shuffle className="w-4 h-4" />
                {hasLots ? 'Redraw Lots' : 'Draw Lots'}
              </button>
            </div>

            <div className="flex items-start gap-2 text-xs text-fg-muted px-1">
              <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
              <p>
                Drag by the grip to change who performs when. Lot numbers stay with the team they were drawn for.
                Every change is pushed live to the judges of this panel.
              </p>
            </div>

            <SearchField
              value={teamQuery}
              onChange={setTeamQuery}
              placeholder="Search teams by name or coach…"
              label="Search teams"
            />
            {teamQuery && (
              <p className="text-xs text-fg-muted px-1 m-0">Clear the search to drag teams into a new order.</p>
            )}

            <SortableList
              items={teamQuery ? teams.filter((t) => matchesSearch(teamQuery, t.name, t.coachName)) : teams}
              emptyMessage={`No teams match "${teamQuery}".`}
              getKey={(team) => String(team._id)}
              onReorder={setTeamsTracked}
              onCommit={() => persistTeamOrder(teamsRef.current)}
              accent={'rgb(var(--accent))'}
              disabled={Boolean(teamQuery)}
              renderItem={(team, index) => {
                const isExpanded = String(expandedTeamId) === String(team._id);
                return (
                  <div>
                    <div className="flex items-center gap-3">
                      <LotBadge lotNo={team.lotNo} position={teamQuery ? teams.indexOf(team) : index} />
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-ink text-sm truncate">{team.name}</p>
                        <p className="text-xs text-fg-muted truncate">
                          {team.coachName ? `Coach: ${team.coachName} · ` : ''}
                          {team.playerCount} athlete{team.playerCount !== 1 ? 's' : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpandedTeamId(isExpanded ? null : team._id)}
                        className="flex items-center gap-1 px-3 min-h-[44px] rounded-lg text-xs font-bold text-fg-muted hover:text-ink hover:bg-ink/5 transition-colors"
                      >
                        <Users className="w-3.5 h-3.5" />
                        {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="mt-3 pl-1 border-l-2 border-line">
                        <p className="type-tag mb-2 pl-3 text-accent-fg">
                          Athlete order
                        </p>
                        <div className="pl-3">
                          <SortableList
                            items={team.players}
                            getKey={(player) => String(player._id)}
                            onReorder={(next) => handlePlayersReorder(team._id, next)}
                            onCommit={() => persistPlayerOrder(team._id, currentPlayersOf(team._id))}
                            accent={'rgb(var(--accent))'}
                            emptyMessage="No athletes registered in this category for this team."
                            renderItem={(player, playerIndex) => (
                              <div className="flex items-center gap-3">
                                <LotBadge lotNo={player.lotNo} position={playerIndex} />
                                <div className="min-w-0">
                                  <p className="text-sm text-ink truncate">{player.name}</p>
                                  <p className="text-xs text-fg-muted">{player.gender} · {ageGroupLabel(player.ageGroup)}</p>
                                </div>
                              </div>
                            )}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              }}
            />

            <div className="flex items-center justify-end gap-3 pt-2">
              {saving && <span className="text-xs text-fg-muted">Saving…</span>}
              <button onClick={() => persistTeamOrder(teamsRef.current)} disabled={saving} className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-sm text-ink min-h-[44px] disabled:opacity-50 bg-accent text-on-accent">
                <Save className="w-4 h-4" /> Save Order
              </button>
            </div>
          </div>
        )}
      </DarkCard>
    </div>
  );
};

export default AdminLots;
