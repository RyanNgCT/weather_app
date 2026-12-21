import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  listLocations,
  createLocation,
  refreshLocation,
  deleteLocation,
  logInteraction,
  ApiRequestError,
} from '../api';
import { isLocationOutdated } from '../freshness';
import type {
  CreateLocationPayload,
  ForecastArea,
  Location,
  ProviderProps,
  StoreValue,
} from '../types';

const StoreContext = createContext<StoreValue | null>(null);

export function StoreProvider({ children }: ProviderProps) {
  const [locations, setLocations] = useState<Location[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [refreshingId, setRefreshingId] = useState<number | null>(null);
  const [isRefreshingAll, setIsRefreshingAll] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const initialLoadRef = useRef<Promise<Location[]> | null>(null);
  const locationsRef = useRef<Location[]>([]);
  const refreshingAllRef = useRef(false);

  const applyLocations = useCallback((next: Location[]) => {
    locationsRef.current = next;
    setLocations(next);
  }, []);

  const load = useCallback(async (): Promise<Location[]> => {
    try {
      const data = await listLocations();
      applyLocations(data.locations);
      setError(null);
      return data.locations;
    } catch (err) {
      setError(err);
      return [];
    } finally {
      setIsLoading(false);
    }
  }, [applyLocations]);

  const ensureInitialLoad = useCallback((): Promise<Location[]> => {
    if (!initialLoadRef.current) {
      // The first locations GET resolves the visitor session, so it must settle
      // before any location creation request starts.
      initialLoadRef.current = load().then((next) => {
        if (next.length > 0) setSelectedId((current) => current ?? next[0].id);
        return next;
      });
    }
    return initialLoadRef.current;
  }, [load]);

  useEffect(() => {
    void ensureInitialLoad();
  }, [ensureInitialLoad]);

  const effectiveSelectedId = (() => {
    if (locations.length === 0) return null;
    return locations.some((l) => l.id === selectedId) ? selectedId : locations[0].id;
  })();

  const create = useCallback(
    async (payload: CreateLocationPayload) => {
      setError(null);
      logInteraction('location_create_submitted', payload);
      try {
        await ensureInitialLoad();
        const created = await createLocation(payload);
        const next = await load();
        const targetId = created?.id ?? next[next.length - 1]?.id;
        if (targetId) setSelectedId(targetId);
        setIsAdding(false);
        logInteraction('location_created', {
          locationId: targetId,
          latitude: created.latitude,
          longitude: created.longitude,
        });
        return created;
      } catch (err) {
        setError(err);
        logInteraction('location_create_failed', {
          latitude: payload.latitude,
          longitude: payload.longitude,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
        throw err;
      }
    },
    [ensureInitialLoad, load],
  );

  const createArea = useCallback(
    async (area: ForecastArea) => {
      const match = (items: Location[]) =>
        items.find(
          (location) =>
            location.latitude === area.latitude && location.longitude === area.longitude,
        );
      const selectExisting = (location: Location) => {
        setSelectedId(location.id);
        setError(null);
        logInteraction('location_existing_selected', { locationId: location.id });
        return { location, alreadySaved: true };
      };
      await ensureInitialLoad();
      const existing = match(locationsRef.current);
      if (existing) return selectExisting(existing);
      try {
        const location = await create({ latitude: area.latitude, longitude: area.longitude });
        return { location, alreadySaved: false };
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 409) {
          // Another tab may have saved the same label point since our last listing.
          const { locations: next } = await listLocations();
          applyLocations(next);
          const concurrent = match(next);
          if (concurrent) return selectExisting(concurrent);
        }
        throw error;
      }
    },
    [applyLocations, create, ensureInitialLoad],
  );

  const refresh = useCallback(
    async (id: number) => {
      if (refreshingAllRef.current) return;
      setRefreshingId(id);
      setError(null);
      logInteraction('location_refresh_clicked', { locationId: id });
      try {
        await refreshLocation(id);
        await load();
        logInteraction('location_refreshed', { locationId: id });
      } catch (err) {
        setError(err);
        logInteraction('location_refresh_failed', {
          locationId: id,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
      } finally {
        setRefreshingId(null);
      }
    },
    [load],
  );

  const refreshAll = useCallback(async () => {
    if (refreshingAllRef.current) return { refreshed: 0, failed: 0 };
    const now = Date.now();
    const ids = locations
      .filter((location) => isLocationOutdated(location, now))
      .map((location) => location.id);
    if (ids.length === 0) return { refreshed: 0, failed: 0 };

    refreshingAllRef.current = true;
    setIsRefreshingAll(true);
    setError(null);
    logInteraction('location_refresh_all_clicked', { locationIds: ids });
    try {
      const results = await Promise.allSettled(ids.map((id) => refreshLocation(id)));
      const failedResults = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      const failed = failedResults.length;
      const refreshed = ids.length - failed;
      await load();
      if (failed > 0) {
        const firstError = failedResults[0].reason;
        setError(firstError);
        logInteraction('location_refresh_all_failed', {
          locationIds: ids,
          refreshed,
          failed,
          error: firstError instanceof Error ? firstError.message : 'Unknown error',
        });
      } else {
        logInteraction('location_refreshed_all', { locationIds: ids, refreshed });
      }
      return { refreshed, failed };
    } finally {
      refreshingAllRef.current = false;
      setIsRefreshingAll(false);
    }
  }, [load, locations]);

  const remove = useCallback(
    async (id: number) => {
      setDeletingId(id);
      setError(null);
      logInteraction('location_delete_clicked', { locationId: id });
      try {
        await deleteLocation(id);
        applyLocations(locationsRef.current.filter((l) => l.id !== id));
        // effectiveSelectedId falls back to the first remaining location if this was selected.
        setSelectedId((current) => (current === id ? null : current));
        logInteraction('location_deleted', { locationId: id });
      } catch (err) {
        setError(err);
        logInteraction('location_delete_failed', {
          locationId: id,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
        // The list may be stale (e.g. already deleted elsewhere), so resync before surfacing the error.
        await load();
        throw err;
      } finally {
        setDeletingId(null);
      }
    },
    [applyLocations, load],
  );

  const value: StoreValue = {
    locations,
    selectedId: effectiveSelectedId,
    isAdding,
    isLoading,
    refreshingId,
    isRefreshingAll,
    deletingId,
    error,
    select: setSelectedId,
    setAdding: (nextIsAdding) => {
      setIsAdding(nextIsAdding);
      if (nextIsAdding) logInteraction('location_form_opened');
    },
    create,
    createArea,
    refresh,
    refreshAll,
    remove,
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside StoreProvider');
  return ctx;
}

export function useSelectedLocation(): Location | null {
  const { locations, selectedId } = useStore();
  return locations.find((l) => l.id === selectedId) ?? null;
}
