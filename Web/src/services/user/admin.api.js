import api from '../api-client.js';

/**
 * Admin API surface, parameterised by base path so `/admin`, `/superadmin` and
 * `/judge` can share it.
 *
 * `getProfile` (`GET ${basePath}/profile`) and `addScore`
 * (`POST ${basePath}/scores`) were removed: neither path is declared by any
 * router — not admin, not superadmin — and neither had a caller. They only
 * advertised a 404.
 *
 * Note that not every method here is valid for every base path. `register` and
 * `getAllPlayers` exist under `/admin` but NOT under `/superadmin`, which is why
 * super-admin.api.js drops them explicitly rather than inheriting them.
 */
export const createAdminAPI = (basePath = '/admin') => ({
  register: (data) => api.post(`${basePath}/register`, data),
  login: (data) => api.post(`${basePath}/login`, data),
  getDashboard: () => api.get(`${basePath}/dashboard`),
  getAllTeams: (params) => api.get(`${basePath}/teams`, { params }),
  // Invite-only meets (State / National / International, user rule 2026-12-14).
  // An admin's meet is the signed-in one; the super admin names it.
  getInvitedCoaches: (competitionId) => api.get(`${basePath}/invited-coaches`, { params: { competitionId } }),
  setInvitedCoaches: (coachIds, competitionId) => api.put(`${basePath}/invited-coaches`, { coachIds, competitionId }),
  getTeamDetails: (teamId, params) => api.get(`${basePath}/teams/${teamId}`, { params }),
  getAllPlayers: (params) => api.get(`${basePath}/players`, { params }),
  getTeamScores: (params) => api.get(`${basePath}/scores/team`, { params }),
  getIndividualScores: (params) => api.get(`${basePath}/scores/individual`, { params }),
  getTeamRankings: (params) => api.get(`${basePath}/scores/team-rankings`, { params }),
  /**
   * Record the physical lucky draw for one tied group (COP 1.12.4), first place first.
   * @param {{gender, ageGroup, competitionType, apparatus, order: string[], competition?: string}} data
   */
  recordTieBreakDraw: (data) => api.post(`${basePath}/tie-break/draws`, data),
  /** @param {{gender, ageGroup, competitionType, apparatus, groupKey: string, competition?: string}} data */
  clearTieBreakDraw: (data) => api.delete(`${basePath}/tie-break/draws`, { data }),
  getSubmittedTeams: (params) => api.get(`${basePath}/teams/submitted`, { params }),
  saveJudges: (data) => api.post(`${basePath}/judges/bulk`, data),
  getJudges: (params) => api.get(`${basePath}/judges`, { params }),
  getAllJudgesSummary: (params) => api.get(`${basePath}/judges/summary`, { params }),
  updateJudge: (judgeId, data) => api.put(`${basePath}/judges/${judgeId}`, data),
  createSingleJudge: (data) => api.post(`${basePath}/judges`, data),
  deleteJudge: (judgeId) => api.delete(`${basePath}/judges/${judgeId}`),
  /**
   * Registered judges who can be seated on a panel.
   *
   * Judges register themselves, so this search is the only way a slot gets
   * filled — an empty result means that person has not signed up yet.
   */
  searchJudgeAccounts: (q) => api.get(`${basePath}/judge-accounts`, { params: { q } }),
  startAgeGroup: (data) => api.post(`${basePath}/age-groups/start`, data),
  saveScores: (data, config) => api.post(`${basePath}/scores/save`, data, config),
  unlockScores: (scoreId) => api.put(`${basePath}/scores/${scoreId}/unlock`),
  /** Reopen one athlete (on one apparatus) for the judges. */
  unlockPlayerForJudges: (scoreId, playerId, apparatus) =>
    api.put(`${basePath}/scores/${scoreId}/players/${playerId}/unlock`, { apparatus }),
  // Give a judge (or every seat, with no judgeType) their 3 Edit My Score
  // changes back on one athlete.
  restoreSlipEdits: (scoreId, playerId, apparatus, judgeType) =>
    api.put(`${basePath}/scores/${scoreId}/players/${playerId}/restore-edits`, { apparatus, judgeType }),
  getTransactions: (params) => api.get(`${basePath}/transactions`, { params }),
  /**
   * Finals: who moved from Competition I into Competition II / III. The engine
   * fills them; these read the lists and record a withdrawal or a Competition II
   * draw. `competitionId` is required under /superadmin (no meet in context).
   */
  finals: {
    list: (competitionId) => api.get(`${basePath}/finals`, { params: { competitionId } }),
    recompute: (competitionId) => api.post(`${basePath}/finals/recompute`, { competitionId }),
    withdraw: (finalId, data) => api.post(`${basePath}/finals/${finalId}/withdraw`, data),
    reinstate: (finalId, data) => api.post(`${basePath}/finals/${finalId}/reinstate`, data),
    draw: (finalId, data) => api.post(`${basePath}/finals/${finalId}/draw`, data),
    /** Enter the finalists of one ready final (judges, lots, coaches, public). */
    finalize: (finalId, competitionId) => api.post(`${basePath}/finals/${finalId}/finalize`, { competitionId }),
    /** Finalize every final of the meet that is ready; the rest are reported. */
    finalizeAll: (competitionId) => api.post(`${basePath}/finals/finalize-all`, { competitionId }),
    /** Super Admin only (/superadmin), before the final's first score. */
    reopen: (finalId, competitionId) => api.post(`${basePath}/finals/${finalId}/reopen`, { competitionId }),
  },
  /**
   * Password Help Desk (docs/participation-certificates-plan.md, Part B).
   * Under /admin the server limits it to the accounts of this admin's meets;
   * under /superadmin to everyone but the owner's own account.
   */
  helpdesk: {
    requests: () => api.get(`${basePath}/helpdesk/requests`),
    search: (q, type) => api.get(`${basePath}/helpdesk/accounts`, { params: { q, ...(type ? { type } : {}) } }),
    issueCode: (type, id) => api.post(`${basePath}/helpdesk/accounts/${type}/${id}/code`),
    temporaryPassword: (type, id, reason) => api.post(`${basePath}/helpdesk/accounts/${type}/${id}/temporary-password`, { reason }),
    changeEmail: (type, id, data) => api.post(`${basePath}/helpdesk/accounts/${type}/${id}/email`, data),
  },
});

export const adminAPI = createAdminAPI('/admin');
