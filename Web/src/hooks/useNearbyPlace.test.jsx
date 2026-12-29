import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const lookupPlace = vi.hoisted(() => vi.fn());
vi.mock('@/services/auth/auth.api.js', () => ({ authAPI: { lookupPlace } }));

import { useNearbyPlace } from './useNearbyPlace';

const getCurrentPosition = vi.fn();
const answerWith = (coords) => getCurrentPosition.mockImplementation((ok) => ok({ coords }));
const mumbai = { town: 'Mumbai', names: ['Mumbai', 'Mumbai Suburban'] };

beforeEach(() => {
  sessionStorage.clear();
  lookupPlace.mockReset().mockResolvedValue({ data: { data: mumbai } });
  getCurrentPosition.mockReset();
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } });
});
afterEach(() => { delete navigator.geolocation; });

describe('useNearbyPlace', () => {
  it('sends a rounded position, and remembers only the names', async () => {
    answerWith({ latitude: 19.119712, longitude: 72.846389, accuracy: 30 });
    const { result } = renderHook(() => useNearbyPlace('coach'));
    act(() => result.current.locate());
    await waitFor(() => expect(result.current.place).toEqual({ ...mumbai, located: true }));
    expect(lookupPlace).toHaveBeenCalledWith(19.12, 72.846);

    const reloaded = renderHook(() => useNearbyPlace('coach'));
    expect(reloaded.result.current.place).toEqual({ ...mumbai, located: true });
    // Another role in the same tab starts clean.
    expect(renderHook(() => useNearbyPlace('judge')).result.current.place).toBeNull();
  });

  it.each([[1, 'denied'], [2, 'unavailable'], [3, 'unavailable']])('error code %i reads as %s', (code, status) => {
    getCurrentPosition.mockImplementation((_ok, fail) => fail({ code }));
    const { result } = renderHook(() => useNearbyPlace('coach'));
    act(() => result.current.locate());
    expect(result.current.status).toBe(status);
    expect(result.current.place).toBeNull();
  });

  it('does not guess a city from a rough position', () => {
    answerWith({ latitude: 19, longitude: 72, accuracy: 50_000 });
    const { result } = renderHook(() => useNearbyPlace('coach'));
    act(() => result.current.locate());
    expect(result.current.status).toBe('imprecise');
    expect(lookupPlace).not.toHaveBeenCalled();
  });

  it('says so when the lookup fails or names no town', async () => {
    answerWith({ latitude: 19, longitude: 72, accuracy: 30 });
    lookupPlace.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({ data: { data: { town: null, names: [] } } });
    const { result } = renderHook(() => useNearbyPlace('coach'));
    await act(async () => result.current.locate());
    expect(result.current.status).toBe('failed');
    await act(async () => result.current.locate());
    expect(result.current.status).toBe('failed');
  });

  it('copes with a browser that has no location at all', () => {
    delete navigator.geolocation;
    const { result } = renderHook(() => useNearbyPlace('coach'));
    act(() => result.current.locate());
    expect(result.current.status).toBe('unavailable');
  });

  it('a place chosen while locating is not overwritten by the late answer', async () => {
    let answer;
    getCurrentPosition.mockImplementation((ok) => { answer = ok; });
    const { result } = renderHook(() => useNearbyPlace('coach'));
    act(() => result.current.locate());
    act(() => result.current.setPlace({ town: 'Pune', names: ['Pune'] }));
    await act(async () => answer({ coords: { latitude: 19, longitude: 72, accuracy: 30 } }));
    expect(result.current.place.town).toBe('Pune');
    expect(result.current.status).toBe('idle');
  });
});
