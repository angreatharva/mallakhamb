import { useCallback, useEffect, useState } from 'react';
import { logger } from '@/infrastructure/logger';
import { superAdminAPI } from '@/services/api';

/**
 * The organisers' competition requests, for the Super Admin only.
 * `requests` is null until loaded; `waiting` counts the undecided ones.
 */
export function useCompetitionRequests(enabled = true) {
  const [requests, setRequests] = useState(null);
  const reload = useCallback(async () => {
    try {
      const response = await superAdminAPI.competitionRequests.list();
      setRequests(response.data?.data || []);
    } catch (error) {
      logger.error('Could not load competition requests', error);
      setRequests((prev) => prev || []);
    }
  }, []);
  useEffect(() => { if (enabled) reload(); }, [enabled, reload]);
  return { requests, reload, waiting: (requests || []).filter((r) => r.status === 'pending').length };
}
