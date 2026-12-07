import { useState } from 'react';
import { useStore } from '../state/store';
import { CloseIcon, CloudIcon, HomeIcon } from './icons';
import { formatTemperature, formatTime } from './format';
import type { KeyboardEvent, MouseEvent } from 'react';
import type { Location } from '../types';

interface SidebarCardProps {
  location: Location;
  isHome: boolean;
}

export function SidebarCard({ location, isHome }: SidebarCardProps) {
  const { selectedId, select, remove, deletingId } = useStore();
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const isSelected = selectedId === location.id;
  const isDeleting = deletingId === location.id;
  const observed = formatTime(location.weather.observed_at);
  const area =
    location.weather.area || `${location.latitude.toFixed(3)}, ${location.longitude.toFixed(3)}`;
  const condition = location.weather.condition || '-';
  const temperature = formatTemperature(location.weather.temperature_c);
  const high = formatTemperature(location.weather.forecast_high_c);
  const low = formatTemperature(location.weather.forecast_low_c);

  const onSelect = () => select(location.id);
  const onDelete = async (event: MouseEvent<HTMLButtonElement>) => {
    // Keep the click from bubbling up to the card and selecting it.
    event.stopPropagation();
    setDeleteError(null);
    try {
      await remove(location.id);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Could not delete location');
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect();
    }
  };
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      aria-pressed={isSelected}
      className={`weather-location-card weather-route-${location.id % 6} group relative w-full shrink-0 cursor-pointer overflow-hidden rounded-2xl border text-left backdrop-blur-xl transition ${
        isSelected
          ? 'border-line/30 bg-white/20 shadow-lg shadow-black/20'
          : 'border-line/10 bg-white/[0.07] hover:bg-white/[0.12]'
      } ${isDeleting ? 'pointer-events-none opacity-50' : ''}`}
    >
      <button
        type="button"
        onClick={(event) => void onDelete(event)}
        disabled={isDeleting}
        aria-label={`Delete ${area}`}
        title="Delete location"
        className="weather-delete absolute right-1.5 top-1.5 z-10 flex h-5 w-5 items-center justify-center rounded-full text-ink/60 transition hover:bg-white/20 hover:text-ink focus-visible:bg-white/20 focus-visible:text-ink disabled:cursor-not-allowed"
      >
        <CloseIcon className="h-3 w-3" />
      </button>
      <div className="flex items-start justify-between gap-3 px-4 pt-3">
        <div className="min-w-0">
          <div className="truncate text-lg font-semibold leading-tight text-ink">{area}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink/70">
            {isHome ? (
              <>
                <span>My Location</span>
                <span className="text-ink/40">·</span>
                <HomeIcon className="h-3 w-3" />
                <span>Home</span>
              </>
            ) : observed ? (
              <span>{observed}</span>
            ) : (
              <span className="text-ink/50">Not refreshed</span>
            )}
          </div>
        </div>
        {/* mt-3 keeps the temperature clear of the delete cross in the top-right corner */}
        <div className="mt-3 text-3xl font-light tabular-nums text-ink/90">{temperature}</div>
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-line/10 px-4 py-2 text-xs">
        <div className="flex items-center gap-2 text-ink/80">
          <CloudIcon className="h-4 w-4 text-ink/70" />
          <span>{condition}</span>
        </div>
        <div className="text-ink/60 tabular-nums">
          H:{high} L:{low}
        </div>
      </div>
      {deleteError && (
        <p
          role="alert"
          className="weather-error border-t border-red-300/30 bg-red-500/15 px-4 py-1.5 text-xs text-red-100"
        >
          {deleteError}
        </p>
      )}
    </div>
  );
}
