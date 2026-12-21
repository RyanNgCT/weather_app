import { useEffect, useState } from 'react';
import type { Location } from './types';

export const STALE_AFTER_MS = 30 * 60 * 1000;

export function isLocationOutdated(location: Location, now: number = Date.now()): boolean {
  const { source, observed_at } = location.weather;
  if (source === 'not-refreshed' || !observed_at) return true;
  const observedAt = Date.parse(observed_at);
  if (Number.isNaN(observedAt)) return true;
  return now - observedAt > STALE_AFTER_MS;
}

export function useNow(intervalMs: number = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}
