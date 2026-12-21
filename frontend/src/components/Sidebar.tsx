import { useMemo, useState } from 'react';
import { useStore } from '../state/store';
import { SearchIcon } from './icons';
import { SidebarCard } from './SidebarCard';
import { AddLocationForm } from './AddLocationForm';
import { RefreshAllLocations } from './RefreshAllLocations';
import { UseMyLocation } from './UseMyLocation';

export function Sidebar() {
  const { locations, isLoading, isAdding } = useStore();
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return locations;
    return locations.filter((location) => {
      const area = location.weather.area?.toLowerCase() ?? '';
      const condition = location.weather.condition?.toLowerCase() ?? '';
      return area.includes(q) || condition.includes(q);
    });
  }, [locations, query]);

  return (
    <aside className="weather-sidebar flex max-h-dvh min-h-0 w-full shrink-0 flex-col gap-3 border-r border-line/5 bg-black/20 p-4 backdrop-blur-2xl md:h-full md:w-[22rem]">
      <div className="relative shrink-0">
        <SearchIcon className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/50" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search"
          className="weather-input w-full rounded-lg border border-line/10 bg-white/[0.08] py-2 pl-9 pr-3 text-sm text-ink placeholder:text-ink/50"
        />
      </div>

      <div className={`grid shrink-0 items-start gap-2 ${isAdding ? '' : 'grid-cols-2'}`}>
        <AddLocationForm />
        <UseMyLocation />
      </div>

      <RefreshAllLocations />

      <div className="weather-location-list flex min-h-0 flex-col gap-2 overflow-y-auto pr-1">
        {isLoading && locations.length === 0 ? (
          <p className="weather-empty rounded-2xl border border-line/10 bg-white/[0.06] p-4 text-sm text-ink/70">
            Loading locations…
          </p>
        ) : filtered.length === 0 && locations.length > 0 ? (
          <p className="weather-empty rounded-2xl border border-line/10 bg-white/[0.06] p-4 text-center text-sm text-ink/60">
            No matches
          </p>
        ) : filtered.length === 0 ? (
          <p className="weather-empty rounded-2xl border border-dashed border-line/15 bg-white/[0.04] p-6 text-center text-sm text-ink/60">
            No locations yet. Add one above.
          </p>
        ) : (
          filtered.map((location) => (
            <SidebarCard
              key={location.id}
              location={location}
              isHome={location.id === locations[0].id}
            />
          ))
        )}
      </div>
    </aside>
  );
}
