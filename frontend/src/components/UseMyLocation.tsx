import { useEffect, useRef, useState } from 'react';
import { listForecastAreas, logInteraction } from '../api';
import { detectPosition, nearestForecastArea, supportedCoordinates } from '../location';
import { useStore } from '../state/store';
import type { ForecastArea } from '../types';
import { CloseIcon } from './icons';

export function UseMyLocation() {
  const { createArea, isLoading } = useStore();
  const busy = useRef(false);
  const attempt = useRef(0);
  const button = useRef<HTMLButtonElement>(null);
  const confirmation = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState<ForecastArea | null>(null);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    confirmation.current?.focus();
  }, [pending]);
  useEffect(
    () => () => {
      attempt.current++;
    },
    [],
  );

  const save = async (area: ForecastArea) => {
    setSaving(true);
    setProgress(`Adding ${area.name}…`);
    try {
      const { location, alreadySaved } = await createArea(area);
      setPending(null);
      setMessage(
        alreadySaved
          ? `Already saved: ${area.name}`
          : `Added: ${area.name}${location.weather.source === 'not-refreshed' ? '. Saved, but weather is unavailable. Try Refresh later.' : ''}`,
      );
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    if (saving) return;
    attempt.current++;
    busy.current = false;
    setPending(null);
    setProgress(null);
    setMessage('Location detection cancelled.');
    button.current?.focus();
  };

  const detect = async () => {
    if (busy.current || isLoading) return;
    busy.current = true;
    const current = ++attempt.current;
    setPending(null);
    setMessage('');
    setProgress('Detecting location…');
    logInteraction('location_detection_requested');
    try {
      const { coords } = await detectPosition();
      if (current !== attempt.current) return;
      if (!supportedCoordinates(coords.latitude, coords.longitude)) {
        throw new Error(
          'Your location is outside the supported range (latitude 1.1–1.5, longitude 103.6–104.1). Add a location manually.',
        );
      }
      if (!Number.isFinite(coords.accuracy) || coords.accuracy < 0) {
        throw new Error(
          'Your browser returned invalid location accuracy. Try again or add a location manually.',
        );
      }
      setProgress('Finding forecast area…');
      let area: ForecastArea;
      try {
        const { areas } = await listForecastAreas();
        area = nearestForecastArea(areas, coords.latitude, coords.longitude);
      } catch {
        throw new Error('Couldn’t find your forecast area. Try again or add a location manually');
      }
      if (current !== attempt.current) return;
      if (coords.accuracy > 1000) {
        setPending(area);
        setMessage(
          `Your location is approximate (accuracy over 1 km). Matched area: ${area.name}.`,
        );
      } else {
        await save(area);
      }
    } catch (error) {
      if (current !== attempt.current) return;
      setMessage(
        error instanceof Error ? error.message : 'Could not add your forecast area. Try again.',
      );
    } finally {
      if (current === attempt.current) {
        busy.current = false;
        setProgress(null);
      }
    }
  };

  const confirm = async () => {
    if (busy.current || !pending) return;
    busy.current = true;
    try {
      await save(pending);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save this area. Try again.');
    } finally {
      busy.current = false;
      setProgress(null);
      button.current?.focus();
    }
  };

  return (
    <div className="weather-geolocation grid min-w-0 content-start gap-2">
      <button
        ref={button}
        type="button"
        onClick={() => void detect()}
        disabled={isLoading || progress !== null}
        className="weather-add-button flex w-full items-center justify-center rounded-2xl border border-line/15 bg-white/[0.07] px-3 py-2.5 text-sm font-medium text-ink/85 backdrop-blur-xl hover:bg-white/[0.12] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-wait disabled:opacity-60"
      >
        Use my location
      </button>
      <div className={message && !progress ? 'flex items-start justify-between gap-2' : 'min-w-0'}>
        <p
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="min-w-0 break-words text-xs text-ink/85"
        >
          {progress ?? message}
        </p>
        {message && !progress && (
          <button
            type="button"
            aria-label="Dismiss message"
            title="Dismiss"
            onClick={() => setMessage('')}
            className="weather-message-dismiss flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink/60 hover:text-ink"
          >
            <CloseIcon className="h-3 w-3" />
          </button>
        )}
      </div>
      {pending && (
        <div className="flex flex-wrap gap-2">
          <button
            ref={confirmation}
            type="button"
            onClick={() => void confirm()}
            disabled={progress !== null}
            className="weather-submit-button rounded-md bg-white/90 px-3 py-2 text-xs font-semibold text-slate-900 disabled:opacity-60"
          >
            Add this area
          </button>
          <button
            type="button"
            onClick={() => void detect()}
            disabled={progress !== null}
            className="rounded-md border border-line/20 px-3 py-2 text-xs text-ink disabled:opacity-60"
          >
            Try again
          </button>
        </div>
      )}
      {(pending || progress) && !saving && (
        <button
          type="button"
          onClick={cancel}
          className="justify-self-start rounded-md border border-line/20 px-3 py-2 text-xs text-ink"
        >
          Cancel
        </button>
      )}
    </div>
  );
}
