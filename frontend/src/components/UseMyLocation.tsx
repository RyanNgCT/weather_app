import { useRef, useState } from 'react';
import { listForecastAreas, logInteraction } from '../api';
import { detectPosition, nearestForecastArea, supportedCoordinates } from '../location';
import { useStore } from '../state/store';

export function UseMyLocation() {
  const { create } = useStore();
  const busy = useRef(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  const detect = async () => {
    if (busy.current) return;
    busy.current = true;
    setMessage('');
    setProgress('Detecting location…');
    logInteraction('location_detection_requested');
    try {
      const { coords } = await detectPosition();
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
      if (coords.accuracy > 1000) {
        throw new Error('Your location is too approximate. Try again or add a location manually.');
      }
      setProgress('Finding forecast area…');
      const { areas } = await listForecastAreas();
      const area = nearestForecastArea(areas, coords.latitude, coords.longitude);
      setProgress(`Adding ${area.name}…`);
      await create({ latitude: area.latitude, longitude: area.longitude });
      setMessage(`Added: ${area.name}`);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'Could not add your forecast area. Try again.',
      );
    } finally {
      busy.current = false;
      setProgress(null);
    }
  };

  return (
    <div className="weather-geolocation grid min-w-0 content-start gap-2">
      <button
        type="button"
        onClick={() => void detect()}
        disabled={progress !== null}
        className="weather-add-button flex w-full items-center justify-center rounded-2xl border border-line/15 bg-white/[0.07] px-3 py-2.5 text-sm font-medium text-ink/85 backdrop-blur-xl hover:bg-white/[0.12] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-wait disabled:opacity-60"
      >
        Use my location
      </button>
      <p role="status" aria-live="polite" aria-atomic="true" className="text-xs text-ink/85">
        {progress ?? message}
      </p>
    </div>
  );
}
