/**
 * Judge Panel Review — /judge/scoring/panel-review
 *
 * Read-only view of every judge's submitted slip for the current player, plus
 * the Senior Judge's override and Final Submit controls.
 *
 * Deliberately does NOT render any part of the scoring form — no Final Score,
 * Difficulty, Execution, Originality, Combination, Score Summary or submit
 * button. Those live on /judge/scoring. The panel average is also withheld
 * here; the aggregate is only computed at Final Submit.
 */
import { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { AlertTriangle, Pencil, Lock, Unlock } from 'lucide-react';
import toast from 'react-hot-toast';
import { logger } from '@/infrastructure/logger';
import { saveErrorMessage } from '@/utils/scoring/saveRequest';
import { judgeAPI } from '@/services/public/judge.api';
import { useAuth } from '../../contexts/AuthContext';
import { useCompetition } from '../../contexts/CompetitionContext';
import { FG } from '@/styles/tokens';
import { useReducedMotion } from '@/hooks/useResponsive';
import { apparatusKey } from '@/utils/scoring/apparatus';
import { useCompetitionLock } from '@/hooks/useCompetitionLock';
import { ConfirmDialog } from '@/components/ui';
import CompetitionLockBanner from '@/components/competition/CompetitionLockBanner';
import {
  getCombinationChecklist,
  analyzePanelMismatches,
  calculateAverageMarks,
  panelScoresToJudgeFields,
} from '@/utils/scoring/copRules';
import { J, JudgeAmbience, MismatchModal, ToleranceModal, OriginalityModal, originalityAwards, seatLabel, SCORING_PATH, SLIP_EDIT_LIMIT, SHOWN_EDIT_LIMIT, ACTIVE_SESSION_KEY, PANEL_TYPES, playerIdOf, normalizeBreakdown, scoringCacheKey, JudgeHeader, ScoringFor } from './judgeShared';
import { useJudgeSession, useJudgeInfo, useJudgePanelData } from './useJudgePanelData';

const JudgePanelReview = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { logout } = useAuth();
  const { clearCompetitionContext } = useCompetition();
  const reduced = useReducedMotion();
  // A finished competition is view-only: no edits, no Final Submit (the server refuses them with 423 too).
  const { locked: competitionLocked } = useCompetitionLock();

  const session = useJudgeSession(location.state);
  const {
    selectedTeam,
    selectedPlayer,
    selectedCompetitionType,
    selectedApparatus,
    selectedGender,
    selectedAgeGroup,
    activeSessionData,
  } = session;

  const judgeInfo = useJudgeInfo();

  /**
   * The seat held for THIS category. A judge who is Senior Judge on one panel
   * and an evaluation judge on another gets the chief's controls only where
   * they actually are the chief.
   */
  const {
    panelScores,
    setPanelScores,
    judgeNameMap,
    finalized,
    setFinalized,
    socket,
    isConnected,
    panelScoresCount,
    effectivePanelSize,
    orderedPanelEntries,
    allPanelSubmitted,
    isSeniorJudge,
    // The seat from the server's panel for this category, the stored seats as
    // the fallback (see useJudgePanelData) — never the stored list alone.
    mySeat,
    myJudgeType,
    scoreId,
    refetchScores,
  // Re-read every 10 s: the socket is the fast path, this is what guarantees a
  // judge's edited slip replaces their old one here even if a broadcast is lost.
  } = useJudgePanelData({ judgeInfo, session, refreshMs: 10_000 });

  const [finalizing, setFinalizing] = useState(false);
  const [showMismatchModal, setShowMismatchModal] = useState(false);
  const [mismatchDismissed, setMismatchDismissed] = useState(false);
  const [showToleranceModal, setShowToleranceModal] = useState(false);
  const [toleranceDismissed, setToleranceDismissed] = useState(false);
  const [showOriginalityModal, setShowOriginalityModal] = useState(false);
  const [originalityDismissed, setOriginalityDismissed] = useState(false);
  const [unlockingSeat, setUnlockingSeat] = useState(null);
  // The seat the themed confirm dialog is asking about (null = closed).
  const [confirmSeat, setConfirmSeat] = useState(null);

  /** Seats whose Edit My Score allowance is used up on this athlete. */
  const seatOutOfEdits = (jt) => !!panelScores[jt] && (Number(panelScores[jt].editCount) || 0) >= SLIP_EDIT_LIMIT;
  const canUnlockEdits = isSeniorJudge && !finalized && !competitionLocked && !!scoreId;

  // The buttons only open the dialog; the dialog's Unlock does the work.
  const unlockEdits = (judgeType) => setConfirmSeat(judgeType);

  const doUnlockEdits = async (judgeType) => {
    setUnlockingSeat(judgeType);
    try {
      await judgeAPI.restoreJudgeEdits(scoreId, playerIdOf(selectedPlayer), {
        apparatus: selectedApparatus,
        judgeType,
      });
      setPanelScores((prev) => (prev[judgeType]
        ? { ...prev, [judgeType]: { ...prev[judgeType], editCount: 0 } }
        : prev));
      toast.success(judgeType === myJudgeType ? 'Your edits are unlocked' : `${judgeType}'s edits are unlocked`);
      refetchScores?.();
    } catch (err) {
      logger.error('Unlock edits failed', err);
      toast.error(err?.response?.data?.error?.message || err?.response?.data?.message || 'Could not unlock the edits');
    } finally {
      setUnlockingSeat(null);
    }
  };

  const combinationChecklist = getCombinationChecklist(selectedApparatus);
  const panelMismatch = analyzePanelMismatches(panelScores, effectivePanelSize);
  const canFinalSubmit = !finalized && !competitionLocked && allPanelSubmitted && isSeniorJudge;

  // Edit My Score: SLIP_EDIT_LIMIT changes per slip for every judge, the
  // Senior Judge included (user rule 2026-11-09). Once a seat has used them
  // all, the Senior Judge of this panel (their own seat too) or an admin
  // gives them back - full reset to SLIP_EDIT_LIMIT (user rule 2026-11-23).
  const myEditsUsed = Number(panelScores[myJudgeType]?.editCount) || 0;
  const myEditsLeft = Math.max(0, SLIP_EDIT_LIMIT - myEditsUsed);
  const outOfEdits = !!panelScores[myJudgeType] && myEditsLeft === 0;
  // The judge is SHOWN one edit fewer than they have (owner, 2026-11-17: "max
  // 3 but we will show 2 max"); the last one is a quiet spare for a genuine
  // slip, so Edit My Score still works while the count reads 0.
  const shownEditsLeft = Math.max(0, myEditsLeft - 1);

  // Two separate blocks, each with its own alert. A slip mismatch means the
  // panel recorded different routines; a tolerance breach means they recorded
  // the same routine and marked it too differently. Final Submit waits on both.
  const hasSlipMismatch = panelMismatch.difficultyMismatch || panelMismatch.combinationMismatch;

  // The Senior Judge's slip is the reference, so only two people need telling:
  // the Senior Judge (who resolves it) and any judge whose own slip differs
  // from theirs. A judge who already agrees with the Senior Judge is not part
  // of the disagreement and is left alone.
  const isMismatchedJudge = panelMismatch.disagreeingJudges.includes(myJudgeType);
  const shouldSeeMismatch = hasSlipMismatch && panelScoresCount > 0 && (isSeniorJudge || isMismatchedJudge);

  // Same rule for the tolerance alert: the chief, plus the execution judges
  // whose own total sits away from the chief's.
  const isToleranceJudge = panelMismatch.toleranceOffJudges.includes(myJudgeType);
  const shouldSeeTolerance = panelMismatch.hasToleranceBreach && (isSeniorJudge || isToleranceJudge);

  // Originality (user rule 2026-12-12): the Senior Judge hears about any panel
  // judge's award, a panel judge about the Senior Judge's. Shown before the
  // mismatch and tolerance alerts, even with neither; never blocks Final Submit.
  const awards = originalityAwards(panelScores, isSeniorJudge ? PANEL_TYPES.filter((jt) => jt !== 'Senior Judge') : ['Senior Judge']);
  const shouldSeeOriginality = awards.length > 0;
  const originalityKey = awards.map((a) => `${a.judgeType}:${a.value}`).join('|');

  /*
   * Fingerprints of what each alert is ABOUT, so the dialogs follow the live
   * panel feed instead of only the first read:
   *   - a slip that changes over the socket and still disagrees re-opens the
   *     alert, even if an earlier version of it was dismissed;
   *   - a disagreement resolved over the socket closes the dialog, rather than
   *     leaving it open with nothing left to list.
   * Section totals only: the 10 s re-read replaces detailed slips with
   * total-only ones, and keying on checklist detail would re-pop every read.
   */
  const slipFingerprint = (seats, read) => seats
    .map((jt) => (panelScores[jt] ? Number(read(panelScores[jt]) ?? 0).toFixed(2) : '-'))
    .join('|');
  // A non-Senior judge is only shown their own slip against the chief's, so
  // another judge's edit must not re-open their dialog.
  const alertSeats = isSeniorJudge ? PANEL_TYPES : ['Senior Judge', myJudgeType];
  const mismatchKey = shouldSeeMismatch
    ? [
        slipFingerprint(alertSeats, (e) => e.breakdown?.difficulty?.total),
        slipFingerprint(alertSeats, (e) => e.breakdown?.combination?.total),
        panelMismatch.disagreeingJudges.join(','),
      ].join('#')
    : '';
  const toleranceKey = shouldSeeTolerance ? slipFingerprint(alertSeats, (e) => e.score) : '';

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, []);

  useEffect(() => {
    if (!mismatchKey) setShowMismatchModal(false);
    else setMismatchDismissed(false);
  }, [mismatchKey]);

  useEffect(() => {
    if (!toleranceKey) setShowToleranceModal(false);
    else setToleranceDismissed(false);
  }, [toleranceKey]);

  useEffect(() => {
    if (!originalityKey) setShowOriginalityModal(false);
    else setOriginalityDismissed(false);
  }, [originalityKey]);

  // First in the queue; an alert already open is not covered over.
  useEffect(() => {
    if (originalityDismissed || showMismatchModal || showToleranceModal) return;
    if (shouldSeeOriginality) setShowOriginalityModal(true);
  }, [shouldSeeOriginality, originalityDismissed, showMismatchModal, showToleranceModal]);

  // Surface mismatches as soon as the panel data lands — after Originality.
  useEffect(() => {
    if (mismatchDismissed) return;
    if (shouldSeeOriginality && !originalityDismissed) return;
    if (shouldSeeMismatch) setShowMismatchModal(true);
  }, [shouldSeeMismatch, mismatchDismissed, shouldSeeOriginality, originalityDismissed]);

  // The tolerance alert queues behind the mismatch one: when a panel trips both
  // (which is common — judges who disagree about the routine also disagree
  // about the mark), stacking two dialogs would hide one behind the other.
  //
  // Gated on `mismatchDismissed` rather than on `showMismatchModal`: both
  // effects run in the same commit, so the mismatch modal's own `setState` has
  // not landed yet when this one reads it, and both dialogs would open at once.
  useEffect(() => {
    if (toleranceDismissed) return;
    if (shouldSeeOriginality && !originalityDismissed) return;
    if (shouldSeeMismatch && !mismatchDismissed) return;
    if (shouldSeeTolerance) setShowToleranceModal(true);
  }, [shouldSeeTolerance, toleranceDismissed, shouldSeeMismatch, mismatchDismissed, shouldSeeOriginality, originalityDismissed]);

  // Once the Senior Judge finalizes, every judge on this page — not just the
  // one who clicked Final Submit — should bounce back to the team roster.
  // `finalized` flips true here either locally (the Senior Judge's own
  // finalizePanelScore call) or via the `scores_saved_notification` socket
  // event every other judge receives, so one effect covers both.
  useEffect(() => {
    if (!finalized) return;
    const t = setTimeout(() => goBackToTeam(), 800);
    return () => clearTimeout(t);
  }, [finalized]);

  const goBackToScoring = () => {
    if (finalized) {
      toast.error('Cannot edit — panel score is already finalized');
      return;
    }
    if (outOfEdits) {
      toast.error(`You have used all ${SLIP_EDIT_LIMIT} edits for this athlete. Ask the admin to restore your edits.`);
      return;
    }
    // Drop any unsaved marks left by an earlier, abandoned edit, so the slip
    // opens on the score actually submitted — which may since have changed.
    try {
      const key = scoringCacheKey(selectedTeam, selectedPlayer, judgeInfo);
      if (key) localStorage.removeItem(key);
    } catch {
      // storage unavailable — the slip still loads the submitted score
    }
    // The slip on screen goes along: if the edit screen's own read fails on a
    // weak link it opens on this, never on a blank form (judging e2e loop F1).
    const mine = panelScores[myJudgeType];
    navigate(SCORING_PATH, {
      state: {
        ...activeSessionData,
        resumeEditing: true,
        editFrom: mine?.breakdown ? { score: mine.score, breakdown: mine.breakdown } : null,
      },
    });
  };

  const goBackToTeam = () => {
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
    const returnTo = activeSessionData?.returnTo
      || (selectedTeam?._id ? `/judge/team/${selectedTeam._id}` : '/judge/dashboard');
    navigate(returnTo, {
      state: selectedTeam?._id
        ? {
            team: selectedTeam,
            competitionType: selectedCompetitionType,
            apparatus: selectedApparatus,
            gender: selectedGender,
            ageGroup: selectedAgeGroup,
          }
        : undefined,
    });
  };

  const handleLogout = async () => {
    clearCompetitionContext?.();
    await logout(navigate);
    toast.success('Logged out successfully');
  };

  const finalizePanelScore = async () => {
    if (!canFinalSubmit) return;
    if (panelMismatch.hasBlockingMismatch) {
      toast.error('Resolve Difficulty and Combination mismatches before final submit');
      setMismatchDismissed(false);
      setShowMismatchModal(true);
      return;
    }
    // COP §3.4 — a breach is scored on the base score, (execution average +
    // Senior) ÷ 2. The Senior Judge must have acknowledged the tolerance
    // dialog (tapped Understood) first, so the gap was on screen before they
    // lock the panel on it; until then the button re-opens the dialog.
    if (panelMismatch.hasToleranceBreach && !toleranceDismissed) {
      setShowToleranceModal(true);
      return;
    }
    setFinalizing(true);
    try {
      const fields = panelScoresToJudgeFields(panelScores);
      const calc = calculateAverageMarks(fields, effectivePanelSize);
      const payload = {
        teamId: selectedTeam._id,
        gender: selectedGender || mySeat?.gender,
        ageGroup: selectedAgeGroup || mySeat?.ageGroup,
        competitionType: selectedCompetitionType,
        competitionId: judgeInfo.competition?._id || judgeInfo.competition,
        isFinalSubmit: true,
        judgeType: myJudgeType,
        panelSize: effectivePanelSize,
        playerScores: [{
          playerId: playerIdOf(selectedPlayer),
          playerName: selectedPlayer.name,
          apparatus: selectedApparatus,
          judgeScores: fields,
          executionAverage: calc.executionAvg,
          baseScore: calc.baseScore,
          baseScoreApplied: calc.baseScoreApplied,
          toleranceUsed: calc.tolerance,
          averageMarks: calc.average,
          finalScore: calc.average,
          panelSize: effectivePanelSize,
          isFinalized: true,
          finalizedAt: new Date().toISOString(),
          breakdown: panelScores[myJudgeType]?.breakdown || {},
          judgeSlips: Object.values(panelScores).map((entry) => {
            const roleMap = {
              'Senior Judge': 'SR_JUDGE',
              'Judge 1': 'J1',
              'Judge 2': 'J2',
              'Judge 3': 'J3',
              'Judge 4': 'J4',
            };
            const b = normalizeBreakdown(entry.breakdown, entry.score);
            return {
              judgeRole: roleMap[entry.judgeType] || 'J1',
              difficultyScore: b.difficulty.total || 0,
              combinationScore: b.combination.total || 0,
              executionScore: b.execution || 0,
              bonusScore: b.bonus === 0.20 ? 0.20 : 0,
              total: parseFloat(entry.score) || 0,
              // Each judge's own breakdown, so the Final Submit broadcast shows
              // every card with its own marks. Totals-only slips (detailed:
              // false) are left out: storing them would overwrite the element
              // counts the server already holds for that judge.
              ...(b.detailed ? { breakdown: entry.breakdown } : {}),
              submittedAt: entry.timestamp || new Date(),
              isChiefPrefilled: entry.judgeType === 'Senior Judge',
            };
          }),
        }],
      };
      await judgeAPI.saveScore(payload);
      try {
        // Keyed by athlete AND apparatus: an athlete entered for three of them
        // is judged three times, and marking the athlete alone would grey out
        // the other two before anyone had scored them.
        const sKey = `judge_submitted_players_${selectedTeam._id}`;
        const prev = JSON.parse(sessionStorage.getItem(sKey) || '{}');
        prev[`${playerIdOf(selectedPlayer)}::${apparatusKey(selectedApparatus)}`] = true;
        sessionStorage.setItem(sKey, JSON.stringify(prev));
      } catch {
        // best-effort cache of "already scored" markers
      }
      if (socket?.connected) {
        socket.emit('scores_saved', {
          roomId: `scoring_${selectedGender || mySeat?.gender}_${selectedAgeGroup || mySeat?.ageGroup}_${selectedCompetitionType}`,
          playerId: playerIdOf(selectedPlayer),
          scores: { finalScore: calc.average, panelSize: effectivePanelSize },
        });
      }
      setFinalized(true);
      toast.success(calc.baseScoreApplied
        ? `Base score ${calc.average.toFixed(2)} locked for ${selectedPlayer.name}`
        : `Final score ${calc.average.toFixed(2)} locked for ${selectedPlayer.name}`);
      // Navigation back to the team page is handled by the `finalized` effect
      // above, so every judge (not just this one) redirects the same way.
    } catch (error) {
      logger.error('Failed to finalize panel score:', error);
      toast.error(saveErrorMessage(error, 'Failed to finalize score'));
    } finally {
      setFinalizing(false);
    }
  };

  if (!judgeInfo || !selectedPlayer) return null;

  // Edit My Score, the edits left and (Senior Judge, at 0) Unlock my edits.
  // They sit on the judge's own score card (user, 2026-11-23); the header
  // keeps them only until the judge has a slip, i.e. a card.
  const myEditControls = (
    <>
        {!finalized && !competitionLocked && (
          <button
            type="button"
            onClick={goBackToScoring}
            disabled={outOfEdits}
            aria-disabled={outOfEdits}
            className="disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 px-4 py-2.5 rounded-xl border text-sm font-bold transition-all duration-200 hover:bg-ink/5 tap-safe"
            style={{ borderColor: 'rgb(var(--accent) / 0.4)', color: 'rgb(var(--accent-fg))' }}
          >
            <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
            Edit My Score
          </button>
        )}
        {!finalized && !competitionLocked && panelScores[myJudgeType] && (
          <span
            data-testid="edits-left"
            className={`text-xs font-bold px-2.5 py-1.5 rounded-full ${outOfEdits ? 'bg-danger-tint text-danger-fg' : 'bg-surface-sunken text-fg-muted'}`}
          >
            {outOfEdits ? (isSeniorJudge ? 'No edits left' : 'No edits left — ask the Senior Judge') : `${shownEditsLeft} of ${SHOWN_EDIT_LIMIT} edits left`}
          </span>
        )}
        {canUnlockEdits && outOfEdits && (
          <button
            type="button"
            onClick={() => unlockEdits(myJudgeType)}
            disabled={unlockingSeat === myJudgeType}
            className="disabled:opacity-50 flex items-center gap-2 px-4 py-2.5 rounded-xl border text-sm font-bold transition-all duration-200 hover:bg-ink/5 tap-safe"
            style={{ borderColor: 'rgb(var(--accent) / 0.4)', color: 'rgb(var(--accent-fg))' }}
          >
            <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
            Unlock my edits
          </button>
        )}
    </>
  );

  return (
    <div className="min-h-dvh relative pb-24 lg:pb-0 bg-bg text-fg">
      <JudgeAmbience />

      {/*  Header  */}
      <JudgeHeader
        wide
        back={{
          label: finalized ? 'Back to team' : 'Back to scoring',
          onClick: () => { if (!finalized) goBackToScoring(); else goBackToTeam(); },
        }}
        title={judgeInfo.name}
        subtitle={myJudgeType}
        context={<ScoringFor name={selectedPlayer.name} team={selectedTeam?.name} />}
        live={isConnected}
        onLogout={handleLogout}
      />

      <main className="relative z-10 max-w-[1400px] mx-auto px-3 sm:px-6 py-4 sm:py-5" id="main-content">
        <CompetitionLockBanner className="mb-4" />
        <div className="space-y-5 pb-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="type-display-s text-fg">Panel Review</h2>
              <p className="text-xs mt-1 text-fg-muted">
                {panelScoresCount}
                {effectivePanelSize ? ` / ${effectivePanelSize}` : ''} judges submitted
                {effectivePanelSize ? ` · ${effectivePanelSize}-judge panel` : ''}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {/* No slip of mine yet: there is no card to carry the button. */}
              {!panelScores[myJudgeType] && myEditControls}
              {finalized && (
                <span className="flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-full bg-success-tint text-success-fg">
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" /> Finalized
                </span>
              )}
            </div>
          </div>

          {/* Originality — summary strip, first like its popup. Information only. */}
          {shouldSeeOriginality && (
            <button type="button" onClick={() => { setOriginalityDismissed(false); setShowOriginalityModal(true); }} className="w-full flex items-center justify-between gap-3 p-3.5 rounded-xl border text-left" style={{ background: 'rgb(var(--danger-fg) / 0.08)', borderColor: 'rgb(var(--danger-fg) / 0.3)' }}>
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 text-danger-fg"/>
                <span className="text-sm font-bold text-ink">
                  Originality considered — {awards.map((a) => `${seatLabel(a.judgeType, judgeNameMap)} +${a.value.toFixed(2)}`).join(', ')}
                </span>
              </div>
              <span className="text-xs font-bold px-2 py-1 rounded-lg flex-shrink-0" style={{ background: 'rgb(var(--danger-fg) / 0.15)', color: FG.danger }}>View Details</span>
            </button>
          )}

          {/* Panel mismatch — inline summary strip (mismatch modal is the primary alert).
              Shown to the same people as the modal: the Senior Judge and the judges
              whose slips differ from theirs. */}
          {shouldSeeMismatch && (
            <button type="button" onClick={() => { setMismatchDismissed(false); setShowMismatchModal(true); }} className="w-full flex items-center justify-between gap-3 p-3.5 rounded-xl border text-left" style={{ background: 'rgb(var(--danger-fg) / 0.08)', borderColor: 'rgb(var(--danger-fg) / 0.3)' }}>
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 text-danger-fg"/>
                <span className="text-sm font-bold text-ink">
                  {[
                    (isSeniorJudge ? panelMismatch.difficultyMismatch : panelMismatch.judgeMismatchDetails?.[myJudgeType]?.difficulty) && 'Difficulty',
                    (isSeniorJudge ? panelMismatch.combinationMismatch : panelMismatch.judgeMismatchDetails?.[myJudgeType]?.combination) && 'Combination',
                  ].filter(Boolean).join(' · ')} mismatch detected
                </span>
              </div>
              <span className="text-xs font-bold px-2 py-1 rounded-lg flex-shrink-0" style={{ background: 'rgb(var(--danger-fg) / 0.15)', color: FG.danger }}>View Details</span>
            </button>
          )}

          {/* Tolerance — its own strip, in its own colour, because it is a
              separate block on Final Submit and resolved a different way. */}
          {shouldSeeTolerance && (
            <button type="button" onClick={() => { setToleranceDismissed(false); setShowToleranceModal(true); }} className="w-full flex items-center justify-between gap-3 p-3.5 rounded-xl border text-left" style={{ background: 'rgb(var(--warning-fg) / 0.09)', borderColor: 'rgb(var(--warning-fg) / 0.35)' }}>
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 text-warning-fg"/>
                <span className="text-sm font-bold text-ink">
                  Tolerance exceeded — gap {Number(panelMismatch.toleranceInfo?.difference ?? 0).toFixed(2)} over ±{Number(panelMismatch.toleranceInfo?.tolerance ?? 0).toFixed(2)}
                </span>
              </div>
              <span className="text-xs font-bold px-2 py-1 rounded-lg flex-shrink-0" style={{ background: 'rgb(var(--warning-fg) / 0.18)', color: FG.warning }}>View Details</span>
            </button>
          )}

          {/* Detailed per-judge slips — SR judge sees all cards, others only their own */}
          {!isSeniorJudge && !orderedPanelEntries.some(([jt]) => jt === myJudgeType) && panelScoresCount > 0 && (
            <div className="rounded-xl border p-4 text-center bg-surface-sunken border-line">
              <p className="text-sm text-fg-muted">You haven&apos;t submitted yet — other judges&apos; scores are visible only to the Senior Judge.</p>
            </div>
          )}
          {!isSeniorJudge && orderedPanelEntries.some(([jt]) => jt === myJudgeType) && panelScoresCount > 1 && (
            <div className="rounded-xl border p-3 flex items-center gap-2" style={{ background: 'rgb(var(--accent) / 0.05)', borderColor: 'rgb(var(--accent) / 0.15)' }}>
              <Lock className="w-3.5 h-3.5 flex-shrink-0 text-fg-muted" />
              <p className="text-xs text-fg-muted">
                {panelScoresCount - 1} other judge{panelScoresCount - 1 > 1 ? 's have' : ' has'} submitted. Scores are visible to the Senior Judge only.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
            {(isSeniorJudge ? orderedPanelEntries : orderedPanelEntries.filter(([jt]) => jt === myJudgeType)).map(([judge, data]) => {
              const b = normalizeBreakdown(data.breakdown, data.score);
              const isYou = judge === myJudgeType;
              const checkedMap = b.combination.checked || {};
              // Slips loaded from the server carry only the section total, so
              // listing "failed" items there would be a guess, not a fact.
              const failedItems = b.detailed
                ? combinationChecklist.filter((item) => !checkedMap[item.id])
                : null;
              const judgeName = judgeNameMap[judge];
              return (
                <div key={judge} className="rounded-2xl border p-4 space-y-3"
                  style={{
                    background: isYou ? 'rgb(var(--accent) / 0.12)' : 'rgb(var(--ink) / 0.03)',
                    borderColor: isYou ? J.purple : 'rgb(var(--ink) / 0.1)',
                  }}>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-ink flex items-center gap-2">
                        {judge}
                        {isYou && (
                          <span className="text-xs px-2 py-0.5 rounded-md bg-surface-raised text-accent-fg">You</span>
                        )}
                      </div>
                      {judgeName && (
                        <p className="text-xs mt-0.5 text-fg-muted">{judgeName}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="text-2xl font-black" style={{ color: isYou ? 'rgb(var(--accent-fg))' : FG.ink }}>
                        {Number(data.score).toFixed(2)}
                      </div>
                    </div>
                  </div>

                  {isYou && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {myEditControls}
                    </div>
                  )}
                  {canUnlockEdits && !isYou && seatOutOfEdits(judge) && (
                    <button
                      type="button"
                      onClick={() => unlockEdits(judge)}
                      disabled={unlockingSeat === judge}
                      aria-label={`Unlock edits for ${judge}`}
                      className="disabled:opacity-50 w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-sm font-bold transition-all duration-200 hover:bg-ink/5 tap-safe"
                      style={{ borderColor: 'rgb(var(--accent) / 0.4)', color: 'rgb(var(--accent-fg))' }}
                    >
                      <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                      {unlockingSeat === judge ? 'Unlocking…' : 'Unlock edits'}
                    </button>
                  )}

                  <div className="space-y-1">
                    <p className="type-tag text-fg-secondary">Difficulty</p>
                    <div className="flex flex-wrap gap-2 text-xs text-fg">
                      {b.detailed && (
                        <>
                          <span>A: {b.difficulty.aClass ?? 0}</span>
                          <span>B: {b.difficulty.bClass ?? 0}</span>
                          <span>C: {b.difficulty.cClass ?? 0}</span>
                        </>
                      )}
                      <span className="font-bold text-ink">{b.detailed ? '= ' : ''}{(b.difficulty.total ?? 0).toFixed(2)}</span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <p className="type-tag text-fg-secondary">
                      Combination · {(b.combination.total ?? 0).toFixed(2)} / 1.60
                    </p>
                    {failedItems === null ? null : failedItems.length === 0 ? (
                      <p className="text-xs text-success-fg">All requirements met</p>
                    ) : (
                      <ul className="space-y-0.5">
                        {failedItems.map((item) => (
                          <li key={item.id} className="text-xs text-fg-muted">
                            −{item.penalty.toFixed(2)} {item.rule}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="flex gap-4 text-xs text-fg">
                    <span>Execution: <strong className="text-ink">{(b.execution || 0).toFixed(2)}</strong></span>
                    <span>Originality: <strong className="text-ink">{(b.bonus || 0).toFixed(2)}</strong></span>
                  </div>
                </div>
              );
            })}
          </div>

          {panelScoresCount === 0 && (
            <p className="text-center text-sm py-8 text-fg-muted">
              Waiting for judges to submit…
            </p>
          )}

          {/* No panel average is shown here — the aggregate is deliberately
              withheld from the panel until Final Submit. */}

          <div className="flex flex-col sm:flex-row gap-3">
            {canFinalSubmit && (
              <button type="button"
                // Only a slip mismatch locks this button. On a tolerance breach
                // it becomes "Final Submit with Base Score" (COP §3.4).
                onClick={() => finalizePanelScore()} disabled={finalizing || panelMismatch.hasBlockingMismatch} className="flex-1 flex items-center justify-center gap-2 p-4 rounded-2xl text-ink font-bold min-h-[52px]" style={{
                  background: panelMismatch.hasBlockingMismatch
                    ? 'rgb(var(--ink) / 0.1)'
                    : panelMismatch.hasToleranceBreach
                      ? 'rgb(var(--warning-fill))'
                      : 'rgb(var(--success-fill))',
                  // Near-black on the bright amber and green fills (D6); ink on the locked tint.
                  color: panelMismatch.hasBlockingMismatch ? undefined : 'rgb(var(--warning-on))',
                  opacity: finalizing || panelMismatch.hasBlockingMismatch ? 0.6 : 1,
                }}>
                {finalizing ? (
                  <>
                    <div className="animate-spin w-5 h-5 rounded-full border-2 border-ink/30 border-t-ink"/>
                    Finalizing…
                  </>
                ) : (
                  <>
                    <Lock className="w-4 h-4" aria-hidden="true" />
                    {panelMismatch.hasToleranceBreach && !panelMismatch.hasBlockingMismatch
                      ? `Final Submit with Base Score ${Number(panelMismatch.toleranceInfo?.baseScore ?? 0).toFixed(2)}`
                      : 'Final Submit'}
                  </>
                )}
              </button>
            )}
            {isSeniorJudge && !allPanelSubmitted && !finalized && (
              <p className="flex-1 text-center text-xs self-center text-fg-muted">
                Final Submit unlocks when all {effectivePanelSize || 'panel'} judges have submitted
                {panelMismatch.hasBlockingMismatch ? ' and the mismatch above is resolved' : ''}
              </p>
            )}
            {/* Why the button next to this is greyed out. Without it a Senior
                Judge with a full panel sees a dead button and no reason. */}
            {canFinalSubmit && panelMismatch.hasBlockingMismatch && (
              <p className="flex-1 text-center text-xs self-center text-warning-fg">
                Final Submit is locked — resolve the Difficulty / Combination mismatch
              </p>
            )}
            {canFinalSubmit && !panelMismatch.hasBlockingMismatch && panelMismatch.hasToleranceBreach && (
              <p className="flex-1 text-center text-xs self-center text-warning-fg">
                Outside tolerance — resolve the gap, or final submit on the COP §3.4 base score
              </p>
            )}
            {!isSeniorJudge && !finalized && (
              <p className="flex-1 text-center text-xs self-center text-fg-muted">
                Waiting for Senior Judge to Final Submit and lock scores
              </p>
            )}
            <button
              type="button"
              onClick={goBackToTeam}
              className="flex-1 flex items-center justify-center gap-2 p-4 rounded-2xl text-ink font-bold transition-all duration-300 min-h-[52px]"
              style={{ background: 'rgb(var(--ink) / 0.1)', border: '1px solid rgb(var(--ink) / 0.2)' }}
            >
              Return to Team
            </button>
          </div>
        </div>
      </main>

      {/* Modals */}
      {/* Also gated on the live condition, so a mismatch resolved over the
          socket never flashes an empty dialog before the effect closes it. */}
      <ConfirmDialog
        open={!!confirmSeat}
        onClose={() => setConfirmSeat(null)}
        onConfirm={() => doUnlockEdits(confirmSeat)}
        title={confirmSeat === myJudgeType ? 'Unlock your edits?' : `Unlock ${confirmSeat}'s edits?`}
        confirmText="Unlock"
      >
        {/* SHOWN_EDIT_LIMIT, not SLIP_EDIT_LIMIT: judges are shown one edit
            fewer than they have (owner, 2026-11-17), so this says 2. */}
        <p>
          {confirmSeat === myJudgeType ? 'You get' : `${confirmSeat} gets`} {SHOWN_EDIT_LIMIT} edits back
          for {selectedPlayer?.name || 'this athlete'}. No marks change.
        </p>
      </ConfirmDialog>

      <OriginalityModal
        isOpen={showOriginalityModal && shouldSeeOriginality}
        onClose={() => { setShowOriginalityModal(false); setOriginalityDismissed(true); }}
        awards={awards}
        isSeniorJudge={isSeniorJudge}
        judgeNameMap={judgeNameMap}
      />
      <MismatchModal
        isOpen={showMismatchModal && shouldSeeMismatch}
        onClose={() => { setShowMismatchModal(false); setMismatchDismissed(true); }}
        panelMismatch={panelMismatch}
        panelScores={panelScores}
        isSeniorJudge={isSeniorJudge}
        myJudgeType={myJudgeType}
        judgeNameMap={judgeNameMap}
        combinationChecklist={combinationChecklist}
      />
      <ToleranceModal
        isOpen={showToleranceModal && shouldSeeTolerance}
        onClose={() => { setShowToleranceModal(false); setToleranceDismissed(true); }}
        panelMismatch={panelMismatch}
        panelScores={panelScores}
        isSeniorJudge={isSeniorJudge}
        myJudgeType={myJudgeType}
        judgeNameMap={judgeNameMap}
      />
    </div>
  );
};

export default JudgePanelReview;
