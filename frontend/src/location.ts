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
      reject(new Error('Location detection is unavailable. Add a location manually.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      resolve,
      () => {
        reject(new Error('Could not detect your location. Try again or add a location manually.'));
      },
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
