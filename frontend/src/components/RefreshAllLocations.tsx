import { useState } from 'react';
import { isLocationOutdated, useNow } from '../freshness';
import { useStore } from '../state/store';
import { CloseIcon, RefreshIcon } from './icons';

export function RefreshAllLocations() {
  const { locations, isLoading, isRefreshingAll, refreshingId, refreshAll } = useStore();
  const now = useNow();
  const [feedback, setFeedback] = useState<string | null>(null);
  const hasOutdated = locations.some((location) => isLocationOutdated(location, now));

  if (isLoading || !hasOutdated) return null;

  const onRefreshAll = async () => {
    setFeedback(null);
    const { refreshed, failed } = await refreshAll();
    if (failed > 0) {
      setFeedback(
        refreshed > 0
          ? `Refreshed ${refreshed} of ${refreshed + failed} locations. Some could not be refreshed.`
          : 'Could not refresh locations. Try again.',
      );
    }
  };

  return (
    <div className="weather-refresh-all-wrap grid shrink-0 gap-1.5">
      <button
        type="button"
        onClick={() => void onRefreshAll()}
        disabled={isRefreshingAll || refreshingId !== null}
        className="weather-refresh weather-refresh-all flex w-full items-center justify-center gap-1.5 rounded-2xl border border-line/15 bg-white/[0.08] px-3 py-2 text-xs font-medium text-ink/85 backdrop-blur-xl hover:bg-white/[0.14] disabled:cursor-not-allowed disabled:opacity-60"
      >
        <RefreshIcon className={`h-3.5 w-3.5 ${isRefreshingAll ? 'animate-spin' : ''}`} />
        <span>{isRefreshingAll ? 'Refreshing all…' : 'Refresh All Locations'}</span>
      </button>
      {feedback && (
        <div className="flex items-start justify-between gap-2">
          <p role="alert" className="min-w-0 break-words text-xs text-ink/85">
            {feedback}
          </p>
          <button
            type="button"
            aria-label="Dismiss message"
            title="Dismiss"
            onClick={() => setFeedback(null)}
            className="weather-message-dismiss flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink/60 hover:text-ink"
          >
            <CloseIcon className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
}
