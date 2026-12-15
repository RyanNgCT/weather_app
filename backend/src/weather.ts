export class WeatherProviderError extends Error {}

export interface ForecastArea {
  name: string;
  latitude: number;
  longitude: number;
}

class WeatherRateLimitError extends WeatherProviderError {}

interface ForecastPayload {
  code?: number;
  errorMsg?: string;
  data?: ForecastRoot;
  area_metadata?: AreaMetadata[];
  items?: ForecastItem[];
}

interface ForecastRoot {
  area_metadata?: AreaMetadata[];
  items?: ForecastItem[];
}

interface AreaMetadata {
  name?: string;
  label_location?: {
    latitude?: number | string;
    longitude?: number | string;
  };
}

interface ForecastItem {
  update_timestamp?: string;
  timestamp?: string;
  valid_period?: {
    text?: string;
  };
  forecasts?: Array<{
    area?: string;
    forecast?: string;
  }>;
}

interface ReadingPayload {
  code?: number;
  errorMsg?: string;
  data?: {
    stations?: WeatherStation[];
    readings?: WeatherReading[];
    readingType?: string;
    readingUnit?: string;
  };
}

interface WeatherStation {
  id?: string;
  name?: string;
  location?: {
    latitude?: number | string;
    longitude?: number | string;
  };
}

interface WeatherReading {
  timestamp?: string;
  data?: Array<{
    stationId?: string;
    value?: number | string;
  }>;
}

interface RegionMetadata {
  name?: string;
  labelLocation?: {
    latitude?: number | string;
    longitude?: number | string;
  };
}

interface UvPayload {
  code?: number;
  errorMsg?: string;
  data?: {
    records?: Array<{
      timestamp?: string;
      updatedTimestamp?: string;
      index?: Array<{
        hour?: string;
        value?: number | string;
      }>;
    }>;
  };
}

interface PsiPayload {
  code?: number;
  errorMsg?: string;
  data?: {
    regionMetadata?: RegionMetadata[];
    items?: Array<{
      timestamp?: string;
      updatedTimestamp?: string;
      readings?: Record<string, Record<string, number | string>>;
    }>;
  };
}

interface TwentyFourHourPayload {
  code?: number;
  errorMsg?: string;
  data?: {
    records?: Array<{
      timestamp?: string;
      updatedTimestamp?: string;
      general?: {
        temperature?: {
          low?: number | string;
          high?: number | string;
        };
      };
      periods?: Array<{
        timePeriod?: {
          start?: string;
          text?: string;
        };
        regions?: Record<string, { text?: string; code?: string }>;
      }>;
    }>;
  };
}

interface FourDayPayload {
  code?: number;
  errorMsg?: string;
  items?: Array<{
    update_timestamp?: string;
    timestamp?: string;
    forecasts?: Array<{
      date?: string;
      timestamp?: string;
      forecast?: string;
      temperature?: {
        low?: number | string;
        high?: number | string;
      };
    }>;
  }>;
}

export interface ForecastPeriod {
  label: string;
  forecast: string;
}

export interface DailyForecast {
  date: string;
  forecast: string;
  temperature_low_c: number | null;
  temperature_high_c: number | null;
}

export interface WeatherSnapshot {
  condition: string;
  observed_at: string;
  source: string;
  area: string | null;
  valid_period_text: string | null;
  temperature_c: number | null;
  humidity_percent: number | null;
  rainfall_mm: number | null;
  wind_speed_knots: number | null;
  wind_direction_degrees: number | null;
  forecast_low_c: number | null;
  forecast_high_c: number | null;
  uv_index: number | null;
  psi_twenty_four_hourly: number | null;
  pm25_one_hourly: number | null;
  air_quality_region: string | null;
  forecast_periods: ForecastPeriod[];
  daily_forecast: DailyForecast[];
}

export class SingaporeWeatherClient {
  // The real-time feeds are national, not per-location, so one response serves every saved
  // location. Caching them matters because the keyless API allows only a handful of requests per
  // burst (a refresh needs 7, and each location would repeat them) and answers 429 beyond that.
  private readonly cache = new Map<string, { expiresAt: number; value: Promise<unknown> }>();

  constructor(
    private readonly options: {
      baseUrl?: string;
      apiKey?: string;
      timeoutMs?: number;
      userAgent?: string;
      /** How long a successful feed response is reused. 0 disables caching. Default 60s. */
      cacheTtlMs?: number;
      /** Wait before the single retry of a request that got HTTP 429. Default 10s. */
      rateLimitRetryMs?: number;
    } = {},
  ) {}

  async getCurrentWeather(latitude: number, longitude: number): Promise<WeatherSnapshot> {
    // Let provider errors (429, timeout, bad key) propagate so a failed refresh returns 502
    // and keeps the last good snapshot instead of overwriting it with "Unavailable".
    // That applies to the metric endpoints too: if any one fails, the whole refresh fails
    // rather than saving a snapshot with some metrics silently reset to null.
    const [
      forecastPayload,
      temperature,
      humidity,
      rainfall,
      windSpeed,
      windDirection,
      uv,
      airQuality,
      twentyFourHour,
      fourDay,
    ] = await Promise.all([
      this.fetchLatestForecastPayload(),
      this.fetchNearestReading('air-temperature', latitude, longitude),
      this.fetchNearestReading('relative-humidity', latitude, longitude),
      this.fetchNearestReading('rainfall', latitude, longitude),
      this.fetchNearestReading('wind-speed', latitude, longitude),
      this.fetchNearestReading('wind-direction', latitude, longitude),
      this.fetchUvIndex(),
      this.fetchAirQuality(latitude, longitude),
      this.fetchTwentyFourHourForecast(latitude, longitude),
      this.fetchFourDayForecast(),
    ]);

    return {
      ...this.snapshotFromPayload(forecastPayload, latitude, longitude),
      temperature_c: temperature.value,
      humidity_percent: humidity.value,
      rainfall_mm: rainfall.value,
      wind_speed_knots: windSpeed.value,
      wind_direction_degrees: windDirection.value,
      uv_index: uv.value,
      psi_twenty_four_hourly: airQuality.psi,
      pm25_one_hourly: airQuality.pm25,
      air_quality_region: airQuality.region,
      forecast_low_c: twentyFourHour.low,
      forecast_high_c: twentyFourHour.high,
      forecast_periods: twentyFourHour.periods,
      daily_forecast: fourDay.days,
    };
  }

  async fetchLatestForecastPayload(): Promise<ForecastPayload> {
    return this.fetchCached(`${this.apiBaseUrl()}/v2/real-time/api/two-hr-forecast`);
  }

  async getForecastAreas(): Promise<ForecastArea[]> {
    const payload = await this.fetchLatestForecastPayload();
    if (payload?.code !== undefined && payload.code !== 0) {
      throw new WeatherProviderError(payload.errorMsg || 'Forecast area lookup failed');
    }
    const metadata = (payload?.data ?? payload)?.area_metadata;
    const areas: ForecastArea[] = [];
    for (const entry of Array.isArray(metadata) ? metadata : []) {
      const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
      const lat = entry?.label_location?.latitude;
      const lon = entry?.label_location?.longitude;
      if (
        !name ||
        !['number', 'string'].includes(typeof lat) ||
        !['number', 'string'].includes(typeof lon) ||
        String(lat).trim() === '' ||
        String(lon).trim() === ''
      )
        continue;
      const latitude = Number(lat);
      const longitude = Number(lon);
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < 1.1 ||
        latitude > 1.5 ||
        longitude < 103.6 ||
        longitude > 104.1
      )
        continue;
      areas.push({ name, latitude, longitude });
    }
    if (areas.length === 0) {
      // An unusable successful response is a lookup failure, so a deliberate retry must refetch.
      this.cache.delete(`${this.apiBaseUrl()}/v2/real-time/api/two-hr-forecast`);
      throw new WeatherProviderError('No usable forecast areas');
    }
    return areas;
  }

  async fetchNearestReading(
    endpoint:
      | 'air-temperature'
      | 'relative-humidity'
      | 'rainfall'
      | 'wind-speed'
      | 'wind-direction',
    latitude: number,
    longitude: number,
  ): Promise<{ value: number | null; timestamp: string | null }> {
    const payload = await this.fetchReadingPayload(endpoint);
    if (payload.code !== undefined && payload.code !== 0) {
      throw new WeatherProviderError(
        payload.errorMsg ?? `Weather provider returned an error for ${endpoint}`,
      );
    }

    const stations = payload.data?.stations ?? [];
    const latestReading = payload.data?.readings?.[0];
    const values = latestReading?.data ?? [];
    if (stations.length === 0 || values.length === 0) {
      return { value: null, timestamp: latestReading?.timestamp ?? null };
    }

    const valueByStation = new Map(
      values
        .map((entry) => [entry.stationId, numberOrNull(entry.value)] as const)
        .filter((entry): entry is [string, number] => Boolean(entry[0]) && entry[1] !== null),
    );
    const station = nearestStation(stations, latitude, longitude, valueByStation);
    return {
      value: station ? (valueByStation.get(station.id) ?? null) : null,
      timestamp: latestReading?.timestamp ?? null,
    };
  }

  async fetchReadingPayload(endpoint: string): Promise<ReadingPayload> {
    return this.fetchCached(`${this.apiBaseUrl()}/v2/real-time/api/${endpoint}`);
  }

  async fetchUvIndex(): Promise<{ value: number | null; timestamp: string | null }> {
    const payload = await this.fetchCached<UvPayload>(`${this.apiBaseUrl()}/v2/real-time/api/uv`);
    if (payload.code !== undefined && payload.code !== 0) {
      throw new WeatherProviderError(
        payload.errorMsg ?? 'Weather provider returned an error for uv',
      );
    }

    const record = payload.data?.records?.[0];
    const latest = record?.index?.[0];
    return {
      value: numberOrNull(latest?.value),
      timestamp: record?.updatedTimestamp ?? latest?.hour ?? record?.timestamp ?? null,
    };
  }

  async fetchAirQuality(
    latitude: number,
    longitude: number,
  ): Promise<{
    psi: number | null;
    pm25: number | null;
    region: string | null;
    timestamp: string | null;
  }> {
    const [psiPayload, pm25Payload] = await Promise.all([
      this.fetchCached<PsiPayload>(`${this.apiBaseUrl()}/v2/real-time/api/psi`),
      this.fetchCached<PsiPayload>(`${this.apiBaseUrl()}/v2/real-time/api/pm25`),
    ]);
    for (const payload of [psiPayload, pm25Payload]) {
      if (payload.code !== undefined && payload.code !== 0) {
        throw new WeatherProviderError(
          payload.errorMsg ?? 'Weather provider returned an air quality error',
        );
      }
    }

    const region = nearestRegionName(psiPayload.data?.regionMetadata ?? [], latitude, longitude);
    const psiItem = psiPayload.data?.items?.[0];
    const pm25Item = pm25Payload.data?.items?.[0];
    return {
      psi: valueForRegion(psiItem?.readings?.psi_twenty_four_hourly, region),
      pm25: valueForRegion(pm25Item?.readings?.pm25_one_hourly, region),
      region,
      timestamp: latestTimestamp([
        psiItem?.updatedTimestamp ?? psiItem?.timestamp ?? null,
        pm25Item?.updatedTimestamp ?? pm25Item?.timestamp ?? null,
      ]),
    };
  }

  async fetchTwentyFourHourForecast(
    latitude: number,
    longitude: number,
  ): Promise<{
    low: number | null;
    high: number | null;
    periods: ForecastPeriod[];
    timestamp: string | null;
  }> {
    const payload = await this.fetchCached<TwentyFourHourPayload>(
      `${this.apiBaseUrl()}/v2/real-time/api/twenty-four-hr-forecast`,
    );
    if (payload.code !== undefined && payload.code !== 0) {
      throw new WeatherProviderError(
        payload.errorMsg ?? 'Weather provider returned a 24-hour forecast error',
      );
    }

    const record = payload.data?.records?.[0];
    const region = nearestRegionName(defaultRegions(), latitude, longitude) ?? 'central';
    return {
      low: numberOrNull(record?.general?.temperature?.low),
      high: numberOrNull(record?.general?.temperature?.high),
      periods: (record?.periods ?? [])
        .map((period) => ({
          label: period.timePeriod?.text ?? '',
          forecast: period.regions?.[region]?.text ?? period.regions?.central?.text ?? '',
        }))
        .filter((period) => period.label && period.forecast),
      timestamp: record?.updatedTimestamp ?? record?.timestamp ?? null,
    };
  }

  async fetchFourDayForecast(): Promise<{ days: DailyForecast[]; timestamp: string | null }> {
    const payload = await this.fetchCached<FourDayPayload>(
      `${this.legacyApiBaseUrl()}/v1/environment/4-day-weather-forecast`,
    );
    if (payload.code !== undefined && payload.code !== 0) {
      throw new WeatherProviderError(
        payload.errorMsg ?? 'Weather provider returned a 4-day forecast error',
      );
    }
    const item = payload.items?.[0];
    return {
      days: (item?.forecasts ?? [])
        .map((forecast) => ({
          date: forecast.date ?? forecast.timestamp ?? '',
          forecast: forecast.forecast ?? '',
          temperature_low_c: numberOrNull(forecast.temperature?.low),
          temperature_high_c: numberOrNull(forecast.temperature?.high),
        }))
        .filter((forecast) => forecast.date && forecast.forecast),
      timestamp: item?.update_timestamp ?? item?.timestamp ?? null,
    };
  }

  private apiBaseUrl(): string {
    return this.options.baseUrl ?? 'https://api-open.data.gov.sg';
  }

  private legacyApiBaseUrl(): string {
    return 'https://api.data.gov.sg';
  }

  private fetchCached<T extends { code?: number }>(url: string): Promise<T> {
    const now = Date.now();
    const hit = this.cache.get(url);
    if (hit && hit.expiresAt > now) return hit.value as Promise<T>;

    // Cache the promise itself so concurrent refreshes share one in-flight request.
    const value = this.fetchJson<T>(url);
    this.cache.set(url, { expiresAt: now + (this.options.cacheTtlMs ?? 60_000), value });

    // Never keep a failure (HTTP error, or a 200 whose body carries an error code): the next
    // refresh should retry just the endpoints that failed instead of replaying the error.
    const evict = () => {
      if (this.cache.get(url)?.value === value) this.cache.delete(url);
    };
    value.then((payload) => {
      if (payload?.code !== undefined && payload.code !== 0) evict();
    }, evict);
    return value;
  }

  // A refresh makes 7 requests at once, which is over the keyless burst limit, so one of them
  // gets a 429 whose body says "try again in 10 seconds". Retry that request once after the
  // delay; if it is still limited, surface the error as usual.
  private async fetchJson<T>(url: string): Promise<T> {
    try {
      return await this.fetchJsonOnce<T>(url);
    } catch (error) {
      if (!(error instanceof WeatherRateLimitError)) throw error;
      await new Promise((resolve) => setTimeout(resolve, this.options.rateLimitRetryMs ?? 10_000));
      return this.fetchJsonOnce<T>(url);
    }
  }

  private async fetchJsonOnce<T>(url: string): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 8000);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': this.options.userAgent ?? 'weather-starter/0.1 (educational project)',
          ...(this.options.apiKey ? { 'x-api-key': this.options.apiKey } : {}),
        },
      });

      if (!response.ok) {
        if (response.status === 429) {
          throw new WeatherRateLimitError('Weather provider rate limit reached (HTTP 429)');
        }
        if (response.status === 401 || response.status === 403) {
          throw new WeatherProviderError('Weather provider rejected request (check API key)');
        }
        throw new WeatherProviderError(`Weather provider returned HTTP ${response.status}`);
      }

      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof WeatherProviderError) throw error;
      throw new WeatherProviderError('Unable to reach weather provider');
    } finally {
      clearTimeout(timeout);
    }
  }

  snapshotFromPayload(
    payload: ForecastPayload,
    latitude: number,
    longitude: number,
  ): WeatherSnapshot {
    if (payload.code !== undefined && payload.code !== 0) {
      throw new WeatherProviderError(payload.errorMsg ?? 'Weather provider returned an error');
    }

    const root = payload.data ?? payload;
    const areaMetadata = root.area_metadata ?? [];
    const items = root.items ?? [];
    if (items.length === 0) {
      throw new WeatherProviderError('Forecast response has no items');
    }

    const latestItem = items[0];
    const forecasts = latestItem.forecasts ?? [];
    if (forecasts.length === 0) {
      throw new WeatherProviderError('Forecast item has no area forecasts');
    }

    const forecastByArea = new Map(
      forecasts
        .filter((entry) => entry.area && entry.forecast)
        .map((entry) => [entry.area as string, entry.forecast as string]),
    );

    const nearestArea = nearestAreaName(areaMetadata, latitude, longitude);
    if (nearestArea && forecastByArea.has(nearestArea)) {
      return {
        condition: forecastByArea.get(nearestArea) as string,
        observed_at: latestItem.update_timestamp ?? latestItem.timestamp ?? '',
        source: 'api-open.data.gov.sg',
        area: nearestArea,
        valid_period_text: latestItem.valid_period?.text ?? null,
        temperature_c: null,
        humidity_percent: null,
        rainfall_mm: null,
        wind_speed_knots: null,
        wind_direction_degrees: null,
        forecast_low_c: null,
        forecast_high_c: null,
        uv_index: null,
        psi_twenty_four_hourly: null,
        pm25_one_hourly: null,
        air_quality_region: null,
        forecast_periods: [],
        daily_forecast: [],
      };
    }

    const fallback = forecasts[0];
    return {
      condition: fallback.forecast ?? 'Unknown',
      observed_at: latestItem.update_timestamp ?? latestItem.timestamp ?? '',
      source: 'api-open.data.gov.sg',
      area: fallback.area ?? null,
      valid_period_text: latestItem.valid_period?.text ?? null,
      temperature_c: null,
      humidity_percent: null,
      rainfall_mm: null,
      wind_speed_knots: null,
      wind_direction_degrees: null,
      forecast_low_c: null,
      forecast_high_c: null,
      uv_index: null,
      psi_twenty_four_hourly: null,
      pm25_one_hourly: null,
      air_quality_region: null,
      forecast_periods: [],
      daily_forecast: [],
    };
  }
}

function nearestAreaName(
  areaMetadata: AreaMetadata[],
  latitude: number,
  longitude: number,
): string | null {
  let nearest: { name: string; distance: number } | null = null;

  for (const area of areaMetadata) {
    const lat = Number(area.label_location?.latitude);
    const lon = Number(area.label_location?.longitude);
    if (!area.name || Number.isNaN(lat) || Number.isNaN(lon)) continue;

    const distance = (lat - latitude) ** 2 + (lon - longitude) ** 2;
    if (!nearest || distance < nearest.distance) {
      nearest = { name: area.name, distance };
    }
  }

  return nearest?.name ?? null;
}

function nearestRegionName(
  regions: RegionMetadata[],
  latitude: number,
  longitude: number,
): string | null {
  let nearest: { name: string; distance: number } | null = null;

  for (const region of regions) {
    const lat = Number(region.labelLocation?.latitude);
    const lon = Number(region.labelLocation?.longitude);
    if (!region.name || Number.isNaN(lat) || Number.isNaN(lon)) continue;

    const distance = (lat - latitude) ** 2 + (lon - longitude) ** 2;
    if (!nearest || distance < nearest.distance) {
      nearest = { name: region.name, distance };
    }
  }

  return nearest?.name ?? null;
}

function nearestStation(
  stations: WeatherStation[],
  latitude: number,
  longitude: number,
  valueByStation: Map<string, number>,
): { id: string; distance: number } | null {
  let nearest: { id: string; distance: number } | null = null;

  for (const station of stations) {
    const lat = Number(station.location?.latitude);
    const lon = Number(station.location?.longitude);
    if (!station.id || Number.isNaN(lat) || Number.isNaN(lon) || !valueByStation.has(station.id))
      continue;

    const distance = (lat - latitude) ** 2 + (lon - longitude) ** 2;
    if (!nearest || distance < nearest.distance) {
      nearest = { id: station.id, distance };
    }
  }

  return nearest;
}

function latestTimestamp(timestamps: Array<string | null>): string | null {
  return (
    timestamps
      .filter((timestamp): timestamp is string => Boolean(timestamp))
      .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] ?? null
  );
}

function numberOrNull(value: number | string | null | undefined): number | null {
  // Number(null) and Number('') are 0, which would turn a missing reading into a real "0".
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isNaN(number) ? null : number;
}

function valueForRegion(
  values: Record<string, number | string> | undefined,
  region: string | null,
): number | null {
  if (!values || !region) return null;
  return numberOrNull(values[region]);
}

function defaultRegions(): RegionMetadata[] {
  return [
    { name: 'west', labelLocation: { latitude: 1.35735, longitude: 103.7 } },
    { name: 'north', labelLocation: { latitude: 1.41803, longitude: 103.82 } },
    { name: 'central', labelLocation: { latitude: 1.35735, longitude: 103.82 } },
    { name: 'south', labelLocation: { latitude: 1.29587, longitude: 103.82 } },
    { name: 'east', labelLocation: { latitude: 1.35735, longitude: 103.94 } },
  ];
}
