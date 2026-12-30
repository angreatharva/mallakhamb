/**
 * How long a judge or Scorer waits for a score save before being told to press
 * again. Retrying is safe: the server does not count the same slip sent twice
 * as an edit, so a save that landed but was never answered does no harm.
 */
export const SCORE_SAVE_TIMEOUT_MS = 15_000;

/**
 * What to tell the person whose save failed. No answer at all (time-out, dead
 * link) reads differently from a refusal, which carries the server's reason.
 */
export const saveErrorMessage = (error, fallback) => {
  if (error?.request && !error.response) return 'Not saved: no answer from the server. Check the connection and try again.';
  return error?.response?.data?.error?.message || error?.response?.data?.message || fallback;
};
