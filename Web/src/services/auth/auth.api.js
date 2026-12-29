import api from '../api-client.js';

export const authAPI = {
  /**
   * The authenticated principal, resolved from the httpOnly cookie.
   * Used to rehydrate a session when sessionStorage is empty but the cookie
   * is still valid — a fresh tab, or storage that was evicted (MED-W1).
   */
  me: () => api.get('/auth/me'),
  // userType picks the account when one email owns several (player, coach,
  // admin, judge); omitted, the server takes the first match.
  // `identifier` is an email or, for a player, a Player ID.
  forgotPassword: (identifier, userType) => api.post('/auth/forgot-password', { identifier, userType }),
  verifyOTP: (identifier, otp, userType) => api.post('/auth/verify-otp', { identifier, otp, userType }),
  resetPasswordWithOTP: (identifier, otp, password, userType) => api.post('/auth/reset-password-otp', { identifier, otp, password, userType }),
  // A player with no email: Player ID + the code their coach was given on approving.
  resetWithCoachCode: (identifier, code, password) => api.post('/auth/reset-password-coach', { identifier, code, password }),
  getAssignedCompetitions: () => api.get('/auth/competitions/assigned'),
  // The town a device is in: { town, names }.
  lookupPlace: (latitude, longitude) => api.post('/auth/nearby-place', { latitude, longitude }),
  setCompetition: (competitionId) => api.post('/auth/set-competition', { competitionId }),
};
