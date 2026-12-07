import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { divIcon, latLngBounds } from 'leaflet';
import type { LatLngTuple, Marker as LeafletMarker } from 'leaflet';
import { MapContainer, Marker, TileLayer, ZoomControl, useMap } from 'react-leaflet';
import { useStore } from '../state/store';
import { formatTemperature } from './format';
import type { Location } from '../types';
import 'leaflet/dist/leaflet.css';
import './map.css';

const SINGAPORE: LatLngTuple = [1.3521, 103.8198];
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

function fitLocations(map: ReturnType<typeof useMap>, points: LatLngTuple[]) {
  if (points.length === 0) {
    map.setView(SINGAPORE, 11, { animate: false });
  } else {
    map.fitBounds(latLngBounds(points), {
      paddingTopLeft: [48, 64],
      paddingBottomRight: [48, 48],
      maxZoom: points.length === 1 ? 12 : 16,
      animate: false,
    });
  }
}

function MapViewport({ coordinates, interactive }: { coordinates: string; interactive: boolean }) {
  const map = useMap();

  useEffect(() => {
    const points: LatLngTuple[] = JSON.parse(coordinates);
    const resize = () => {
      map.invalidateSize({ pan: false });
      fitLocations(map, points);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map, coordinates]);

  if (!interactive) return null;

  return (
    <div className="weather-map-actions">
      <button
        type="button"
        className="weather-map-control"
        onClick={() => fitLocations(map, JSON.parse(coordinates))}
      >
        Show all locations
      </button>
    </div>
  );
}

function LocationPin({
  location,
  selected,
  interactive,
}: {
  location: Location;
  selected: boolean;
  interactive: boolean;
}) {
  const { select } = useStore();
  const markerRef = useRef<LeafletMarker>(null);
  const temperature = formatTemperature(location.weather.temperature_c);
  const area =
    location.weather.area || `${location.latitude.toFixed(3)}, ${location.longitude.toFixed(3)}`;
  const label = `${area}: ${temperature}, ${location.weather.condition || 'Conditions unavailable'}`;
  const icon = useMemo(
    () =>
      divIcon({
        className: `weather-map-pin weather-route-${location.id % 6}${selected ? ' weather-map-pin-selected' : ''}`,
        // Only the numeric formatter's output goes into HTML; location text stays in title/alt.
        html: `<span class="weather-map-temperature">${temperature}</span><span class="weather-map-dot"></span>`,
        iconSize: [48, 46],
        iconAnchor: [24, 40],
      }),
    [temperature, selected, location.id],
  );

  useEffect(() => {
    const element = markerRef.current?.getElement();
    if (!element || !interactive) return;
    element.setAttribute('aria-label', label);
    element.setAttribute('aria-pressed', String(selected));
    const onKeyDown = (event: KeyboardEvent) => {
      // Leaflet handles Enter; complete the button behavior for Space.
      if (event.key === ' ') {
        event.preventDefault();
        select(location.id);
      }
    };
    element.addEventListener('keydown', onKeyDown);
    return () => element.removeEventListener('keydown', onKeyDown);
  }, [icon, interactive, label, location.id, select, selected]);

  return (
    <Marker
      ref={markerRef}
      position={[location.latitude, location.longitude]}
      icon={icon}
      title={label}
      alt={label}
      interactive={interactive}
      keyboard={interactive}
      riseOnHover
      zIndexOffset={selected ? 1000 : 0}
      eventHandlers={interactive ? { click: () => select(location.id) } : undefined}
    />
  );
}

function SavedLocationsMap({ interactive = false }: { interactive?: boolean }) {
  const { locations, selectedId, isLoading } = useStore();
  const [tilesFailed, setTilesFailed] = useState(false);
  const [tileAttempt, setTileAttempt] = useState(0);
  const tileResults = useRef({ loaded: 0, failed: 0 });
  // Weather refreshes and selection changes must not reset the user's viewport.
  const coordinates = JSON.stringify(
    locations.map((location) => [location.latitude, location.longitude]),
  );

  return (
    <>
      <MapContainer
        center={SINGAPORE}
        zoom={11}
        className="weather-map"
        zoomControl={false}
        dragging={interactive}
        scrollWheelZoom={interactive}
        doubleClickZoom={interactive}
        touchZoom={interactive}
        boxZoom={interactive}
        keyboard={interactive}
      >
        <TileLayer
          key={tileAttempt}
          url={TILE_URL}
          attribution={
            '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          }
          maxZoom={19}
          eventHandlers={{
            loading: () => {
              tileResults.current = { loaded: 0, failed: 0 };
            },
            tileload: () => {
              tileResults.current.loaded += 1;
            },
            tileerror: () => {
              tileResults.current.failed += 1;
            },
            load: () =>
              setTilesFailed(tileResults.current.failed > 0 && tileResults.current.loaded === 0),
          }}
        />
        <MapViewport coordinates={coordinates} interactive={interactive} />
        {interactive && <ZoomControl position="bottomleft" />}
        {locations.map((location) => (
          <LocationPin
            key={location.id}
            location={location}
            selected={location.id === selectedId}
            interactive={interactive}
          />
        ))}
      </MapContainer>
      {locations.length === 0 && !tilesFailed && (
        <p className="weather-map-notice" role="status">
          {isLoading
            ? 'Loading saved locations…'
            : 'Add a location from the sidebar to see it on the map.'}
        </p>
      )}
      {tilesFailed && (
        <div className="weather-map-error" role="status">
          <span>
            Map tiles unavailable.{locations.length > 0 ? ' Your saved pins are still shown.' : ''}
          </span>
          <button
            type="button"
            onClick={() => {
              setTilesFailed(false);
              setTileAttempt((attempt) => attempt + 1);
            }}
          >
            Retry
          </button>
        </div>
      )}
    </>
  );
}

function FullscreenMap({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current!;
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <dialog
      ref={dialogRef}
      className="weather-map-fullscreen"
      aria-label="Saved locations weather map"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <SavedLocationsMap interactive />
      <button
        ref={closeRef}
        type="button"
        className="weather-map-close weather-map-control"
        onClick={onClose}
      >
        Close
      </button>
    </dialog>,
    document.body,
  );
}

export function MapCard() {
  const [expanded, setExpanded] = useState(false);

  return (
    <section className="weather-map-card" aria-label="Saved locations map">
      <SavedLocationsMap />
      <button
        type="button"
        className="weather-map-expand"
        aria-label="Expand saved locations map"
        aria-haspopup="dialog"
        onClick={() => setExpanded(true)}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" />
        </svg>
      </button>
      {expanded && <FullscreenMap onClose={() => setExpanded(false)} />}
    </section>
  );
}
