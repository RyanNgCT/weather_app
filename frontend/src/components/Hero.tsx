import { useStore, useSelectedLocation } from '../state/store';
import { LocationIcon, RefreshIcon } from './icons';
import { ConditionCard } from './ConditionCard';
import { HourlyStrip } from './HourlyStrip';
import { TenDayForecast } from './TenDayForecast';
import { TileGrid } from './Tiles';
import { MapCard } from './MapCard';
import { formatTemperature, formatTime } from './format';

export function Hero() {
  const { locations, refresh, refreshingId, isRefreshingAll } = useStore();
  const selected = useSelectedLocation();

  if (!selected) {
    return (
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="weather-dashboard mx-auto flex max-w-5xl flex-col gap-3 p-6 lg:p-8">
          <div className="flex min-h-48 items-center justify-center">
            <div className="text-center">
              <p className="text-2xl font-light text-ink/85">Select a location</p>
              <p className="mt-2 text-sm text-ink/60">
                Add a Singapore coordinate from the sidebar to see its weather.
              </p>
            </div>
          </div>
          <MapCard />
        </div>
      </main>
    );
  }

  const isHome = locations[0]?.id === selected.id;
  const area =
    selected.weather?.area || `${selected.latitude.toFixed(3)}, ${selected.longitude.toFixed(3)}`;
  const condition = selected.weather?.condition || 'Conditions unavailable';
  const observed = formatTime(selected.weather?.observed_at);
  const source = selected.weather?.source;
  const isRefreshing = refreshingId === selected.id;
  const temperature = formatTemperature(selected.weather?.temperature_c);
  const high = formatTemperature(selected.weather?.forecast_high_c);
  const low = formatTemperature(selected.weather?.forecast_low_c);

  return (
    <main className="min-w-0 flex-1 overflow-y-auto">
      <div className="weather-dashboard mx-auto flex max-w-5xl flex-col gap-3 p-6 lg:p-8">
        <header className="weather-current flex flex-col items-center pt-6 pb-2 text-center">
          {isHome && (
            <div className="mb-2 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-ink/70">
              <LocationIcon className="h-3 w-3" />
              <span>Home</span>
            </div>
          )}
          <h1 className="text-4xl font-light leading-tight text-ink">{area}</h1>
          <div className="weather-temperature mt-2 text-[6.5rem] font-extralight leading-none tracking-tight text-ink">
            {temperature}
          </div>
          <div className="mt-1 text-lg text-ink/90">{condition}</div>
          <div className="mt-1 text-sm text-ink/70 tabular-nums">
            H:{high} L:{low}
          </div>
          {observed && <div className="mt-3 text-xs text-ink/55">Updated {observed}</div>}
        </header>

        <ConditionCard weather={selected.weather} />

        <HourlyStrip periods={selected.weather?.forecast_periods} />
        <TenDayForecast weather={selected.weather} />
        <MapCard />
        <TileGrid weather={selected.weather} />

        <footer className="mt-2 flex flex-col items-center gap-3 pb-8 text-xs text-ink/55">
          <button
            type="button"
            onClick={() => void refresh(selected.id)}
            disabled={isRefreshing || isRefreshingAll}
            className="weather-refresh flex items-center gap-1.5 rounded-full border border-line/15 bg-white/[0.08] px-3 py-1.5 text-xs font-medium text-ink/85 backdrop-blur-xl hover:bg-white/[0.14] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshIcon className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
          </button>
          <p>
            Weather for {area}
            {source ? ` · ${source}` : ''}
          </p>
        </footer>
      </div>
    </main>
  );
}
