import api from '../api-client.js';

/** The public "Host a competition" form. `api`, not `publicApi`: a POST needs the CSRF header. */
export const sendCompetitionRequest = (data) => api.post('/public/competition-requests', data);
