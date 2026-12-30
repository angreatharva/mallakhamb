import { describe, it, expect, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());
vi.mock('@/services/api-client', () => ({ api: { post }, publicApi: {}, default: { post } }));

import { judgeAPI } from '@/services/public/judge.api';
import { SCORE_SAVE_TIMEOUT_MS, saveErrorMessage } from './saveRequest';

describe('score saves on a weak connection', () => {
  it('a judge slip gives up instead of waiting forever', () => {
    judgeAPI.saveScore({ score: 8 });
    expect(post).toHaveBeenCalledWith('/public/save-score', { score: 8 }, { timeout: SCORE_SAVE_TIMEOUT_MS });
  });

  it('says "not saved" when nobody answered, and the server\'s reason when it refused', () => {
    expect(saveErrorMessage({ request: {}, code: 'ECONNABORTED' }, 'x')).toMatch(/^Not saved/);
    expect(saveErrorMessage({ request: {}, response: { data: { error: { message: 'Locked' } } } }, 'x')).toBe('Locked');
    expect(saveErrorMessage(new Error('boom'), 'x')).toBe('x');
  });
});
