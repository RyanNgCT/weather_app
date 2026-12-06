export type ConditionKind =
  | 'clear-day'
  | 'clear-night'
  | 'partly-cloudy'
  | 'cloudy'
  | 'haze'
  | 'windy'
  | 'rain'
  | 'thunder'
  | 'unknown';

/**
 * Buckets an NEA 2-hour forecast string (e.g. "Partly Cloudy (Night)",
 * "Heavy Thundery Showers with Gusty Winds") into a kind the UI can pick an icon for.
 * Order matters: storm text often also mentions rain or wind, so the most severe bucket wins.
 */
export function classifyCondition(text: string | null | undefined): ConditionKind {
  const value = text?.trim().toLowerCase();
  if (!value) return 'unknown';

  const isNight = value.includes('(night)');

  if (value.includes('thunder')) return 'thunder';
  if (value.includes('rain') || value.includes('shower')) return 'rain';
  if (value.includes('wind')) return 'windy';
  if (value.includes('haz') || value.includes('mist') || value.includes('fog')) return 'haze';
  if (value.includes('partly cloudy')) return 'partly-cloudy';
  if (value.includes('cloudy')) return 'cloudy';
  if (value.includes('fair')) return isNight ? 'clear-night' : 'clear-day';
  return 'unknown';
}
