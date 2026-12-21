import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { listForecastAreas } from '../api';
import { useStore } from '../state/store';
import type { ForecastArea } from '../types';
import { CloseIcon, PlusIcon, SearchIcon } from './icons';

const AREA_LISTBOX_ID = 'forecast-area-options';

function filterAreas(areas: ForecastArea[], query: string) {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return areas;
  return areas.filter((area) => area.name.toLowerCase().includes(normalized));
}

function isSameArea(a: ForecastArea | null, b: ForecastArea) {
  return (
    a !== null && a.name === b.name && a.latitude === b.latitude && a.longitude === b.longitude
  );
}

export function AddLocationForm() {
  const { isAdding, setAdding, create, createArea, select, isLoading } = useStore();
  const [areas, setAreas] = useState<ForecastArea[] | null>(null);
  const [areasLoading, setAreasLoading] = useState(false);
  const [areasError, setAreasError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selectedArea, setSelectedArea] = useState<ForecastArea | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [listOpen, setListOpen] = useState(false);
  const [mode, setMode] = useState<'area' | 'manual'>('area');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const submittingRef = useRef(false);
  const areasRequestRef = useRef(0);
  const listboxRef = useRef<HTMLUListElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const wasAddingRef = useRef(false);

  useEffect(
    () => () => {
      areasRequestRef.current++;
    },
    [],
  );

  useEffect(() => {
    if (wasAddingRef.current && !isAdding) addButtonRef.current?.focus();
    wasAddingRef.current = isAdding;
  }, [isAdding]);

  useEffect(() => {
    if (!listOpen || activeIndex < 0) return;
    const option = listboxRef.current?.children[activeIndex];
    if (option instanceof HTMLElement) option.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, listOpen]);

  const loadAreas = useCallback(async () => {
    const requestId = ++areasRequestRef.current;
    setAreasLoading(true);
    setAreasError(null);
    try {
      const { areas: next } = await listForecastAreas();
      if (requestId !== areasRequestRef.current) return;
      setAreas(next);
    } catch (error) {
      if (requestId !== areasRequestRef.current) return;
      setAreasError(error instanceof Error ? error.message : 'Could not load forecast areas');
    } finally {
      if (requestId === areasRequestRef.current) setAreasLoading(false);
    }
  }, []);

  const filteredAreas = useMemo(() => (areas ? filterAreas(areas, query) : []), [areas, query]);
  const loaded = areas !== null && !areasLoading && !areasError;
  const showList = loaded && listOpen;

  const resetForm = useCallback(() => {
    setQuery('');
    setSelectedArea(null);
    setActiveIndex(-1);
    setListOpen(false);
    setMode('area');
    setLatitude('');
    setLongitude('');
    setSubmitError(null);
  }, []);

  const cancel = useCallback(() => {
    if (submittingRef.current) return;
    areasRequestRef.current++;
    setAreasLoading(false);
    setAreasError(null);
    resetForm();
    setFeedback('');
    setAdding(false);
  }, [resetForm, setAdding]);

  const openForm = () => {
    if (isLoading) return;
    setAdding(true);
    setFeedback('');
    setSubmitError(null);
    if (areas === null) void loadAreas();
  };

  const handleQueryChange = (value: string) => {
    setQuery(value);
    setSelectedArea(null);
    setLatitude('');
    setLongitude('');
    setSubmitError(null);
    setListOpen(true);
    if (!areas) {
      setActiveIndex(-1);
      return;
    }
    const matches = filterAreas(areas, value);
    setActiveIndex(matches.length > 0 ? 0 : -1);
  };

  const chooseArea = (area: ForecastArea) => {
    setSelectedArea(area);
    setQuery(area.name);
    setLatitude(String(area.latitude));
    setLongitude(String(area.longitude));
    setListOpen(false);
    setActiveIndex(-1);
    setSubmitError(null);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (submittingRef.current) return;
      if (listOpen) {
        setListOpen(false);
        setActiveIndex(-1);
      } else {
        cancel();
      }
      return;
    }
    if (!loaded) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filteredAreas.length === 0) {
        setListOpen(true);
        setActiveIndex(-1);
        return;
      }
      if (!listOpen) {
        setListOpen(true);
        setActiveIndex(0);
      } else {
        setActiveIndex((current) => (current < 0 ? 0 : (current + 1) % filteredAreas.length));
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filteredAreas.length === 0) {
        setListOpen(true);
        setActiveIndex(-1);
        return;
      }
      if (!listOpen) {
        setListOpen(true);
        setActiveIndex(filteredAreas.length - 1);
      } else {
        setActiveIndex((current) => (current <= 0 ? filteredAreas.length - 1 : current - 1));
      }
      return;
    }
    if (event.key === 'Enter') {
      if (listOpen && activeIndex >= 0 && filteredAreas[activeIndex]) {
        event.preventDefault();
        chooseArea(filteredAreas[activeIndex]);
      } else if (!selectedArea) {
        event.preventDefault();
        setSubmitError('Select a forecast area from the list before adding.');
      }
    }
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current || isLoading) return;

    if (mode === 'area') {
      if (!selectedArea) {
        setSubmitError(
          !loaded && !areasLoading
            ? 'Forecast areas could not be loaded. Retry the lookup to choose an area.'
            : 'Select a forecast area from the list before adding.',
        );
        return;
      }
      submittingRef.current = true;
      setSubmitting(true);
      setSubmitError(null);
      const area = selectedArea;
      try {
        const { location, alreadySaved } = await createArea(area);
        select(location.id);
        resetForm();
        setFeedback(
          alreadySaved
            ? `Already saved: ${area.name}. Selected the existing location.`
            : `Added: ${area.name}${location.weather.source === 'not-refreshed' ? '. Saved, but weather is unavailable. Try Refresh later.' : ''}`,
        );
        setAdding(false);
      } catch (error) {
        setSubmitError(error instanceof Error ? error.message : 'Could not add location');
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    const nextLatitude = Number(latitude);
    const nextLongitude = Number(longitude);
    if (!Number.isFinite(nextLatitude) || !Number.isFinite(nextLongitude)) {
      setSubmitError('Enter valid latitude and longitude coordinates.');
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await create({ latitude: nextLatitude, longitude: nextLongitude });
      resetForm();
      setFeedback('Location added from coordinates.');
      setAdding(false);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Could not add location');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const showManual = () => {
    setMode('manual');
    setListOpen(false);
    setActiveIndex(-1);
    setSubmitError(null);
  };

  const showSearch = () => {
    setMode('area');
    setSubmitError(null);
  };

  if (!isAdding) {
    return (
      <div className="weather-add-location grid min-w-0 content-start gap-2">
        <button
          ref={addButtonRef}
          type="button"
          onClick={openForm}
          disabled={isLoading}
          className="weather-add-button flex w-full items-center justify-center gap-2 rounded-2xl border border-line/15 bg-white/[0.07] px-3 py-2.5 text-sm font-medium text-ink/85 backdrop-blur-xl hover:bg-white/[0.12] disabled:cursor-wait disabled:opacity-60"
        >
          <PlusIcon />
          <span>Add Location</span>
        </button>
        <div className={feedback ? 'flex items-start justify-between gap-2' : 'min-w-0'}>
          <p
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className={feedback ? 'min-w-0 break-words text-xs text-ink/85' : 'sr-only'}
          >
            {feedback}
          </p>
          {feedback && (
            <button
              type="button"
              aria-label="Dismiss message"
              title="Dismiss"
              onClick={() => setFeedback('')}
              className="weather-message-dismiss flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink/60 hover:text-ink"
            >
              <CloseIcon className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="weather-add-location grid min-w-0 content-start gap-2">
      <form
        onSubmit={onSubmit}
        className="weather-add-form grid gap-2.5 rounded-2xl border border-line/15 bg-white/[0.1] p-3 backdrop-blur-xl"
      >
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink/60">
          Add location
        </p>

        <div
          role="group"
          aria-label="Location entry method"
          className="weather-mode-toggle grid grid-cols-2 gap-1 rounded-lg border border-line/15 p-1"
        >
          <button
            type="button"
            aria-pressed={mode === 'area'}
            onClick={showSearch}
            disabled={submitting}
            className={`rounded-md px-2 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-60 ${
              mode === 'area' ? 'text-ink' : 'text-ink/60 hover:text-ink'
            }`}
          >
            Search areas
          </button>
          <button
            type="button"
            aria-pressed={mode === 'manual'}
            onClick={showManual}
            disabled={submitting}
            className={`rounded-md px-2 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-60 ${
              mode === 'manual' ? 'text-ink' : 'text-ink/60 hover:text-ink'
            }`}
          >
            Enter coordinates
          </button>
        </div>

        {mode === 'area' ? (
          <div
            ref={pickerRef}
            className="grid min-w-0 gap-1.5"
            onBlur={(event) => {
              if (!pickerRef.current?.contains(event.relatedTarget as Node | null)) {
                setListOpen(false);
              }
            }}
          >
            <label htmlFor="forecast-area-search" className="text-[11px] text-ink/60">
              Forecast area
            </label>
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/50" />
              <input
                ref={searchInputRef}
                id="forecast-area-search"
                type="text"
                role="combobox"
                autoComplete="off"
                spellCheck={false}
                autoFocus
                aria-expanded={showList}
                aria-controls={showList && filteredAreas.length > 0 ? AREA_LISTBOX_ID : undefined}
                aria-autocomplete="list"
                aria-activedescendant={
                  showList && activeIndex >= 0 && filteredAreas[activeIndex]
                    ? `${AREA_LISTBOX_ID}-${activeIndex}`
                    : undefined
                }
                value={query}
                onChange={(event) => handleQueryChange(event.target.value)}
                onKeyDown={handleSearchKeyDown}
                onFocus={() => {
                  if (loaded && !selectedArea) setListOpen(true);
                }}
                onClick={() => {
                  if (loaded && !selectedArea) setListOpen(true);
                }}
                disabled={submitting}
                placeholder="Search area, e.g. Bishan"
                className="weather-input w-full min-w-0 rounded-md border border-line/15 bg-white/10 py-2 pl-8 pr-9 text-sm text-ink placeholder:text-ink/45 disabled:cursor-not-allowed disabled:opacity-60"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear forecast area search"
                  title="Clear search"
                  onClick={() => {
                    handleQueryChange('');
                    searchInputRef.current?.focus();
                  }}
                  disabled={submitting}
                  className="weather-input-clear absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-ink/50 hover:text-ink disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <CloseIcon className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {areasLoading && (
              <p role="status" className="text-xs text-ink/70">
                Loading forecast areas…
              </p>
            )}

            {areasError && !areasLoading && (
              <div
                role="alert"
                className="weather-error flex items-start justify-between gap-2 rounded-md border border-red-300/30 bg-red-500/15 px-2.5 py-1.5 text-xs text-red-100"
              >
                <span className="min-w-0 break-words">
                  Couldn’t load forecast areas{areasError ? `: ${areasError}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    searchInputRef.current?.focus();
                    setSubmitError(null);
                    void loadAreas();
                  }}
                  disabled={submitting}
                  className="shrink-0 rounded border border-current px-2 py-0.5 font-semibold hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Retry
                </button>
              </div>
            )}

            {loaded && showList && filteredAreas.length > 0 && (
              <ul
                ref={listboxRef}
                id={AREA_LISTBOX_ID}
                role="listbox"
                aria-label="Forecast areas"
                className="weather-area-results max-h-44 overflow-y-auto rounded-lg p-1"
              >
                {filteredAreas.map((area, index) => {
                  const selected = isSameArea(selectedArea, area);
                  return (
                    <li
                      key={`${area.name}-${area.latitude}-${area.longitude}`}
                      id={`${AREA_LISTBOX_ID}-${index}`}
                      role="option"
                      aria-selected={selected}
                      data-active={index === activeIndex}
                      onMouseEnter={() => setActiveIndex(index)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => chooseArea(area)}
                      className="weather-area-option flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-sm"
                    >
                      <span className="min-w-0 break-words">{area.name}</span>
                      {selected && (
                        <span aria-hidden="true" className="text-xs">
                          ✓
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {loaded && showList && filteredAreas.length === 0 && (
              <p
                role="status"
                className="weather-area-results rounded-lg px-3 py-2 text-sm text-ink/70"
              >
                {query.trim()
                  ? `No forecast areas match “${query.trim()}”.`
                  : 'No forecast areas available.'}
              </p>
            )}

            {loaded && !showList && (
              <p className="text-[11px] text-ink/60">
                {selectedArea
                  ? `Selected ${selectedArea.name}. Choose Add to save it.`
                  : 'Type to search forecast areas, then choose a result.'}
              </p>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <label className="grid min-w-0 gap-1">
              <span className="text-[11px] text-ink/60">Latitude</span>
              <input
                type="number"
                step="any"
                value={latitude}
                onChange={(event) => setLatitude(event.target.value)}
                placeholder="1.3508"
                required
                autoFocus
                disabled={submitting}
                className="weather-input min-w-0 w-full rounded-md border border-line/15 bg-white/10 px-2 py-1.5 text-sm text-ink placeholder:text-ink/45 disabled:cursor-not-allowed disabled:opacity-60"
              />
            </label>
            <label className="grid min-w-0 gap-1">
              <span className="text-[11px] text-ink/60">Longitude</span>
              <input
                type="number"
                step="any"
                value={longitude}
                onChange={(event) => setLongitude(event.target.value)}
                placeholder="103.8390"
                required
                disabled={submitting}
                className="weather-input min-w-0 w-full rounded-md border border-line/15 bg-white/10 px-2 py-1.5 text-sm text-ink placeholder:text-ink/45 disabled:cursor-not-allowed disabled:opacity-60"
              />
            </label>
          </div>
        )}

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={cancel}
            disabled={submitting}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-ink/70 hover:text-ink disabled:cursor-not-allowed disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || isLoading || (mode === 'area' && (!selectedArea || !loaded))}
            className="weather-submit-button rounded-md bg-white/90 px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? 'Adding…' : 'Add'}
          </button>
        </div>

        {submitError && (
          <p
            role="alert"
            className="weather-error break-words rounded-md border border-red-300/30 bg-red-500/15 px-2.5 py-1.5 text-xs text-red-100"
          >
            {submitError}
          </p>
        )}
      </form>
    </div>
  );
}
