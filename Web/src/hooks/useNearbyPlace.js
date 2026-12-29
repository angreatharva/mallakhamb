import { useCallback, useEffect, useRef, useState } from 'react';
import { authAPI } from '@/services/auth/auth.api.js';
import { secureStorage } from '@/utils/auth/secureStorage.js';

/** A fix rougher than this could name the wrong city (common on desktops). */
const MAX_ACCURACY_M = 20_000;
/** About 100 m: enough to name a town, less than an address. */
const coarse = (degrees) => Math.round(degrees * 1000) / 1000;

const storageKey = (userType) => `${userType}_near_place`;

const readStored = (userType) => {
  if (!userType) return null;
  try {
    const stored = JSON.parse(secureStorage.getItem(storageKey(userType)));
    return typeof stored?.town === 'string' && Array.isArray(stored.names) ? stored : null;
  } catch {
    return null;
  }
};

/**
 * The place the chooser screens are narrowed to, for this tab and this role.
 *
 * `place` is null until somebody shares a location or picks a place;
 * `{ town: '', names: [] }` is a deliberate "all places", which is remembered
 * so a reload does not narrow the list again. Only the names are kept, never
 * the coordinates.
 *
 * `status`: idle | locating | denied | unavailable | imprecise | failed.
 */
export const useNearbyPlace = (userType) => {
  const [place, setPlaceState] = useState(() => readStored(userType));
  const [status, setStatus] = useState('idle');
  // Bumped by every choice and role change, so a slow answer cannot undo it.
  const requestRef = useRef(0);

  useEffect(() => {
    requestRef.current += 1;
    setPlaceState(readStored(userType));
    setStatus('idle');
  }, [userType]);

  const setPlace = useCallback((next) => {
    requestRef.current += 1;
    setPlaceState(next);
    setStatus('idle');
    if (!userType) return;
    if (next) secureStorage.setItem(storageKey(userType), JSON.stringify(next));
    else secureStorage.removeItem(storageKey(userType));
  }, [userType]);

  const locate = useCallback(() => {
    if (!navigator.geolocation) {
      setStatus('unavailable');
      return;
    }
    requestRef.current += 1;
    const request = requestRef.current;
    const settle = (next) => { if (request === requestRef.current) setStatus(next); };

    setStatus('locating');
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      if (coords.accuracy > MAX_ACCURACY_M) {
        settle('imprecise');
        return;
      }
      try {
        const response = await authAPI.lookupPlace(coarse(coords.latitude), coarse(coords.longitude));
        const { town, names } = response.data.data;
        if (request !== requestRef.current) return;
        if (town) setPlace({ town, names, located: true });
        else setStatus('failed');
      } catch {
        settle('failed');
      }
    }, (error) => settle(error.code === 1 ? 'denied' : 'unavailable'), {
      timeout: 10_000,
      maximumAge: 10 * 60_000,
    });
  }, [setPlace]);

  return { place, status, locate, setPlace };
};
