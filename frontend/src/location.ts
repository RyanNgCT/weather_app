import type { ForecastArea } from './types';

export function supportedCoordinates(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= 1.1 &&
    latitude <= 1.5 &&
    longitude >= 103.6 &&
    longitude <= 104.1
  );
}

export function detectPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(
        new Error('This browser does not support location detection. Add a location manually.'),
      );
      return;
    }
    const fail = (code: number) => {
      clearTimeout(timeout);
      const message =
        code === 1
          ? 'Location permission was denied. Allow location access in your browser or add a location manually.'
          : code === 3
            ? 'Location detection timed out. Try again or add a location manually.'
            : 'Your position is unavailable. Try again or add a location manually.';
      reject(new Error(message));
    };
    // Also settle when the browser never invokes either callback (for example, an unanswered prompt).
    const timeout = setTimeout(() => fail(3), 15000);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        clearTimeout(timeout);
        resolve(position);
      },
      (error) => fail(error.code),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  });
}

export function nearestForecastArea(
  areas: ForecastArea[],
  latitude: number,
  longitude: number,
): ForecastArea {
  let nearest: { area: ForecastArea; distance: number } | undefined;
  for (const area of areas) {
    if (
      !area ||
      typeof area.name !== 'string' ||
      !area.name.trim() ||
      !supportedCoordinates(area.latitude, area.longitude)
    )
      continue;
    // Great-circle distance (the common Earth-radius factor is unnecessary for ranking).
    const radians = Math.PI / 180;
    const distance =
      Math.sin(((area.latitude - latitude) * radians) / 2) ** 2 +
      Math.cos(latitude * radians) *
        Math.cos(area.latitude * radians) *
        Math.sin(((area.longitude - longitude) * radians) / 2) ** 2;
    if (!nearest || distance < nearest.distance) nearest = { area, distance };
  }
  if (!nearest)
    throw new Error('Could not find a usable forecast area. Try again or add a location manually.');
  return nearest.area;
}
