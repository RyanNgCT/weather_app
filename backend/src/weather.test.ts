import { afterEach, describe, expect, it, vi } from 'vitest';
import { SingaporeWeatherClient, WeatherProviderError } from './weather.js';

const BASE = 'https://api-open.data.gov.sg/v2/real-time/api';

// Shaped like a live GET /v2/real-time/api/two-hr-forecast response.
const twoHourPayload = {
  code: 0,
  data: {
    area_metadata: [
      { name: 'Ang Mo Kio', label_location: { latitude: 1.375, longitude: 103.839 } },
      { name: 'Bedok', label_location: { latitude: 1.321, longitude: 103.924 } },
      { name: 'Jurong West', label_location: { latitude: 1.34039, longitude: 103.705 } },
    ],
    items: [
      {
        update_timestamp: '2026-12-06T11:06:46+08:00',
        timestamp: '2026-12-06T11:00:00+08:00',
        valid_period: {
          start: '2026-12-06T11:00:00+08:00',
          end: '2026-12-06T13:00:00+08:00',
          text: '11.00 am to 1.00 pm',
        },
        forecasts: [
          { area: 'Ang Mo Kio', forecast: 'Partly Cloudy (Day)' },
          { area: 'Bedok', forecast: 'Thundery Showers' },
          { area: 'Jurong West', forecast: 'Light Rain' },
        ],
      },
    ],
  },
  errorMsg: '',
};

// Shaped like the live station-reading endpoints (air-temperature, relative-humidity,
// rainfall, wind-speed, wind-direction): one `readings` entry holding one value per station.
const TIMESTAMP = '2026-12-06T11:53:00+08:00';

function readingPayload(
  stations: Array<{ id: string; latitude: number; longitude: number }>,
  values: Record<string, number | string | null>,
  timestamp = TIMESTAMP,
) {
  return {
    code: 0,
    data: {
      stations: stations.map(({ id, latitude, longitude }) => ({
        id,
        deviceId: id,
        name: id,
        location: { latitude, longitude },
      })),
      readings: [
        {
          timestamp,
          data: Object.entries(values).map(([stationId, value]) => ({ stationId, value })),
        },
      ],
    },
    errorMsg: '',
  };
}

// S109 is in Ang Mo Kio, S107 is in Bedok. Each metric has a different value per station so a
// test can tell which station was picked.
const stations = [
  { id: 'S109', latitude: 1.3793, longitude: 103.85 },
  { id: 'S107', latitude: 1.3135, longitude: 103.9625 },
];

const uvPayload = {
  code: 0,
  data: {
    records: [
      {
        date: '2026-12-06',
        updatedTimestamp: '2026-12-06T11:41:25+08:00',
        timestamp: '2026-12-06T11:00:00+08:00',
        index: [
          { hour: '2026-12-06T11:00:00+08:00', value: 4 },
          { hour: '2026-12-06T10:00:00+08:00', value: 2 },
        ],
      },
    ],
  },
  errorMsg: '',
};

// Shaped like the live psi / pm25 responses: five fixed regions, readings keyed by region.
const regionMetadata = [
  { name: 'north', labelLocation: { latitude: 1.41803, longitude: 103.82 } },
  { name: 'south', labelLocation: { latitude: 1.29587, longitude: 103.82 } },
  { name: 'east', labelLocation: { latitude: 1.35735, longitude: 103.94 } },
  { name: 'west', labelLocation: { latitude: 1.35735, longitude: 103.7 } },
  { name: 'central', labelLocation: { latitude: 1.35735, longitude: 103.82 } },
];

function airQualityPayload(
  readings: Record<string, Record<string, number | string | null>>,
  updatedTimestamp = '2026-12-06T12:30:41+08:00',
) {
  return {
    code: 0,
    data: {
      regionMetadata,
      items: [{ date: '2026-12-06', updatedTimestamp, timestamp: '2026-12-06T12:00:00+08:00', readings }],
    },
    errorMsg: '',
  };
}

// Ang Mo Kio (1.376, 103.851) is nearest the "central" region, Bedok (1.314, 103.96) the "east" one.
const psiPayload = airQualityPayload({
  psi_twenty_four_hourly: { north: 42, south: 50, west: 52, east: 51, central: 54 },
  pm25_twenty_four_hourly: { north: 10, south: 12, west: 13, east: 12, central: 15 },
});
const pm25Payload = airQualityPayload(
  { pm25_one_hourly: { north: 17, south: 25, west: 6, east: 6.5, central: 10 } },
  '2026-12-06T12:35:00+08:00',
);

type Fixtures = Record<string, unknown>;

function defaultFixtures(): Fixtures {
  return {
    'two-hr-forecast': twoHourPayload,
    'air-temperature': readingPayload(stations, { S109: 32.3, S107: 30.1 }),
    'relative-humidity': readingPayload(stations, { S109: 62.9, S107: 70.4 }),
    rainfall: readingPayload(stations, { S109: 0, S107: 1.2 }),
    'wind-speed': readingPayload(stations, { S109: 5, S107: 9 }),
    'wind-direction': readingPayload(stations, { S109: 71, S107: 250 }),
    uv: uvPayload,
    psi: psiPayload,
    pm25: pm25Payload,
  };
}

// Routes each request to its fixture by endpoint name. An override that is an Error (or a
// `{ status }` object) makes just that endpoint fail, so one bad endpoint can be tested alone.
function stubFetch(overrides: Record<string, unknown> = {}) {
  const fixtures = { ...defaultFixtures(), ...overrides };
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    const endpoint = url.slice(url.lastIndexOf('/') + 1);
    if (!(endpoint in fixtures)) throw new Error(`unexpected request to ${url}`);
    const fixture = fixtures[endpoint];
    if (fixture instanceof Error) throw fixture;
    if (fixture && typeof fixture === 'object' && 'status' in fixture) {
      return { ok: false, status: (fixture as { status: number }).status };
    }
    return { ok: true, status: 200, json: async () => fixture };
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function requestedUrls(fetchMock: ReturnType<typeof stubFetch>): string[] {
  return fetchMock.mock.calls.map((call) => call[0]);
}

describe('SingaporeWeatherClient.getCurrentWeather (two-hr-forecast)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requests the two-hr-forecast endpoint', async () => {
    const fetchMock = stubFetch();

    await new SingaporeWeatherClient().getCurrentWeather(1.375, 103.839);

    expect(requestedUrls(fetchMock)).toContain(`${BASE}/two-hr-forecast`);
  });

  it('maps the nearest area forecast onto the snapshot', async () => {
    stubFetch();

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.32, 103.92);

    expect(snapshot).toMatchObject({
      condition: 'Thundery Showers',
      area: 'Bedok',
      observed_at: '2026-12-06T11:06:46+08:00',
      valid_period_text: '11.00 am to 1.00 pm',
      source: 'api-open.data.gov.sg',
    });
  });

  it('falls back to the first forecast when no area has coordinates', async () => {
    stubFetch({ 'two-hr-forecast': { ...twoHourPayload, data: { ...twoHourPayload.data, area_metadata: [] } } });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85);

    expect(snapshot.area).toBe('Ang Mo Kio');
    expect(snapshot.condition).toBe('Partly Cloudy (Day)');
  });

  it('sends the API key on every request when configured', async () => {
    const fetchMock = stubFetch();

    await new SingaporeWeatherClient({ apiKey: 'secret' }).getCurrentWeather(1.35, 103.85);

    expect(fetchMock.mock.calls.length).toBeGreaterThan(0);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.headers).toMatchObject({ 'x-api-key': 'secret' });
    }
  });

  it('rejects with a rate-limit error on HTTP 429 instead of returning an empty snapshot', async () => {
    stubFetch({ 'two-hr-forecast': { status: 429 } });

    await expect(
      new SingaporeWeatherClient({ rateLimitRetryMs: 0 }).getCurrentWeather(1.35, 103.85),
    ).rejects.toThrow(/rate limit/i);
  });

  it('rejects with WeatherProviderError when the provider is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    await expect(
      new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85),
    ).rejects.toBeInstanceOf(WeatherProviderError);
  });

  it('rejects when the response has no forecast items', async () => {
    stubFetch({ 'two-hr-forecast': { code: 0, data: { area_metadata: [], items: [] } } });

    await expect(new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85)).rejects.toThrow(
      'Forecast response has no items',
    );
  });
});

describe('SingaporeWeatherClient.getCurrentWeather (weather metrics)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requests every metric endpoint', async () => {
    const fetchMock = stubFetch();

    await new SingaporeWeatherClient().getCurrentWeather(1.375, 103.839);

    expect(requestedUrls(fetchMock).sort()).toEqual(
      [
        'air-temperature',
        'relative-humidity',
        'rainfall',
        'wind-speed',
        'wind-direction',
        'uv',
        'psi',
        'pm25',
        'two-hr-forecast',
      ]
        .map((endpoint) => `${BASE}/${endpoint}`)
        .sort(),
    );
  });

  it('fills the snapshot metrics from the station nearest the location', async () => {
    stubFetch();

    // Near Ang Mo Kio -> S109.
    const north = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);
    expect(north).toMatchObject({
      temperature_c: 32.3,
      humidity_percent: 62.9,
      rainfall_mm: 0,
      wind_speed_knots: 5,
      wind_direction_degrees: 71,
      uv_index: 4,
    });

    // Near Bedok -> S107.
    const east = await new SingaporeWeatherClient().getCurrentWeather(1.314, 103.96);
    expect(east).toMatchObject({
      temperature_c: 30.1,
      humidity_percent: 70.4,
      rainfall_mm: 1.2,
      wind_speed_knots: 9,
      wind_direction_degrees: 250,
      uv_index: 4,
    });
  });

  it('keeps a genuine zero reading rather than treating it as missing', async () => {
    stubFetch({ rainfall: readingPayload(stations, { S109: 0, S107: 0 }) });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.rainfall_mm).toBe(0);
  });

  it('skips a nearer station that has no value and uses the next nearest', async () => {
    // The 5-minute rainfall feed often lists a station without reporting a value for it.
    stubFetch({ rainfall: readingPayload(stations, { S107: 1.2 }) });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.rainfall_mm).toBe(1.2);
  });

  it('treats null and empty-string readings as missing, not as 0', async () => {
    stubFetch({
      'air-temperature': readingPayload(stations, { S109: null, S107: '' }),
    });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.temperature_c).toBeNull();
  });

  it('returns null metrics, not an error, when a reading feed is empty', async () => {
    stubFetch({
      'relative-humidity': { code: 0, data: { stations: [], readings: [] }, errorMsg: '' },
      uv: { code: 0, data: { records: [] }, errorMsg: '' },
    });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.humidity_percent).toBeNull();
    expect(snapshot.uv_index).toBeNull();
    expect(snapshot.temperature_c).toBe(32.3);
  });

  it('keeps the forecast fields alongside the metrics', async () => {
    stubFetch();

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot).toMatchObject({ condition: 'Partly Cloudy (Day)', area: 'Ang Mo Kio' });
  });

  it.each([
    'air-temperature',
    'relative-humidity',
    'rainfall',
    'wind-speed',
    'wind-direction',
    'uv',
    'psi',
    'pm25',
  ])('rejects the whole refresh when %s is rate limited', async (endpoint) => {
    stubFetch({ [endpoint]: { status: 429 } });

    await expect(
      new SingaporeWeatherClient({ rateLimitRetryMs: 0 }).getCurrentWeather(1.35, 103.85),
    ).rejects.toThrow(/rate limit/i);
  });

  it('retries a 429 once after the delay and succeeds if the provider recovers', async () => {
    // The keyless API 429s part of a 9-request burst and says "try again in 10 seconds".
    let uvCalls = 0;
    const fixtures = defaultFixtures();
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      const endpoint = url.slice(url.lastIndexOf('/') + 1);
      if (endpoint === 'uv' && uvCalls++ === 0) return { ok: false, status: 429 };
      return { ok: true, status: 200, json: async () => fixtures[endpoint] };
    });
    vi.stubGlobal('fetch', fetchMock);

    const snapshot = await new SingaporeWeatherClient({
      rateLimitRetryMs: 0,
    }).getCurrentWeather(1.376, 103.851);

    expect(fetchMock).toHaveBeenCalledTimes(10);
    expect(snapshot.uv_index).toBe(4);
  });

  it('waits rateLimitRetryMs before retrying a 429', async () => {
    vi.useFakeTimers();
    let uvCalls = 0;
    const fixtures = defaultFixtures();
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      const endpoint = url.slice(url.lastIndexOf('/') + 1);
      if (endpoint === 'uv' && uvCalls++ === 0) return { ok: false, status: 429 };
      return { ok: true, status: 200, json: async () => fixtures[endpoint] };
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = new SingaporeWeatherClient({
      rateLimitRetryMs: 10_000,
    }).getCurrentWeather(1.376, 103.851);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(fetchMock).toHaveBeenCalledTimes(9);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ uv_index: 4 });
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });

  it('does not retry non-429 failures', async () => {
    const fetchMock = stubFetch({ uv: { status: 500 } });

    await expect(
      new SingaporeWeatherClient({ rateLimitRetryMs: 0 }).getCurrentWeather(1.35, 103.85),
    ).rejects.toThrow('HTTP 500');

    expect(fetchMock).toHaveBeenCalledTimes(9);
  });

  it.each([
    'air-temperature',
    'relative-humidity',
    'rainfall',
    'wind-speed',
    'wind-direction',
    'uv',
    'psi',
    'pm25',
  ])('rejects with WeatherProviderError when %s is unreachable', async (endpoint) => {
    stubFetch({ [endpoint]: new TypeError('fetch failed') });

    await expect(
      new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85),
    ).rejects.toBeInstanceOf(WeatherProviderError);
  });

  it('rejects when a metric endpoint returns an error body', async () => {
    stubFetch({ 'air-temperature': { code: 5, errorMsg: 'upstream unavailable' } });

    await expect(new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85)).rejects.toThrow(
      'upstream unavailable',
    );
  });
});

describe('SingaporeWeatherClient.getCurrentWeather (air quality)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fills PSI, PM2.5 and the region from the region nearest the location', async () => {
    stubFetch();

    // Near Ang Mo Kio -> central.
    const central = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);
    expect(central).toMatchObject({
      psi_twenty_four_hourly: 54,
      pm25_one_hourly: 10,
      air_quality_region: 'central',
    });

    // Near Bedok -> east.
    const east = await new SingaporeWeatherClient().getCurrentWeather(1.314, 103.96);
    expect(east).toMatchObject({
      psi_twenty_four_hourly: 51,
      pm25_one_hourly: 6.5,
      air_quality_region: 'east',
    });
  });

  it('uses the 24-hour PSI and the 1-hour PM2.5 readings, not the other sub-indices', async () => {
    stubFetch();

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    // pm25_twenty_four_hourly (15) is also in the psi feed; it must not be picked up.
    expect(snapshot.pm25_one_hourly).toBe(10);
    expect(snapshot.psi_twenty_four_hourly).toBe(54);
  });

  it('keeps a genuine zero reading rather than treating it as missing', async () => {
    stubFetch({
      pm25: airQualityPayload({ pm25_one_hourly: { central: 0, east: 0 } }),
    });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.pm25_one_hourly).toBe(0);
  });

  it('treats a null or empty-string reading as missing, not as 0', async () => {
    stubFetch({
      psi: airQualityPayload({ psi_twenty_four_hourly: { central: null } }),
      pm25: airQualityPayload({ pm25_one_hourly: { central: '' } }),
    });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.psi_twenty_four_hourly).toBeNull();
    expect(snapshot.pm25_one_hourly).toBeNull();
    // The region is still known even though it has no reading.
    expect(snapshot.air_quality_region).toBe('central');
  });

  it('returns null air quality, not an error, when the feeds have no items', async () => {
    stubFetch({
      psi: { code: 0, data: { regionMetadata, items: [] }, errorMsg: '' },
      pm25: { code: 0, data: { regionMetadata, items: [] }, errorMsg: '' },
    });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot).toMatchObject({
      psi_twenty_four_hourly: null,
      pm25_one_hourly: null,
      // The temperature still comes through, so one empty feed does not blank the snapshot.
      temperature_c: 32.3,
    });
  });

  it('returns a null region when the feed lists no regions', async () => {
    stubFetch({
      psi: { code: 0, data: { regionMetadata: [], items: psiPayload.data.items }, errorMsg: '' },
    });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.air_quality_region).toBeNull();
    expect(snapshot.psi_twenty_four_hourly).toBeNull();
    expect(snapshot.pm25_one_hourly).toBeNull();
  });

  it('rejects when an air quality endpoint returns an error body', async () => {
    stubFetch({ psi: { code: 5, errorMsg: 'psi unavailable' } });

    await expect(new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85)).rejects.toThrow(
      'psi unavailable',
    );
  });

  it('serves a second location from the cache instead of re-requesting psi and pm25', async () => {
    const fetchMock = stubFetch();
    const client = new SingaporeWeatherClient();

    await client.getCurrentWeather(1.376, 103.851);
    const east = await client.getCurrentWeather(1.314, 103.96);

    expect(requestedUrls(fetchMock).filter((url) => /\/(psi|pm25)$/.test(url))).toHaveLength(2);
    expect(east.air_quality_region).toBe('east');
  });
});

describe('SingaporeWeatherClient feed cache', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('serves a second location from the cache instead of re-requesting the feeds', async () => {
    const fetchMock = stubFetch();
    const client = new SingaporeWeatherClient();

    await client.getCurrentWeather(1.376, 103.851);
    expect(fetchMock).toHaveBeenCalledTimes(9);

    // A different location still gets its own nearest-station values from the cached feeds.
    const east = await client.getCurrentWeather(1.314, 103.96);
    expect(fetchMock).toHaveBeenCalledTimes(9);
    expect(east.temperature_c).toBe(30.1);
  });

  it('shares one request between concurrent refreshes', async () => {
    const fetchMock = stubFetch();
    const client = new SingaporeWeatherClient();

    await Promise.all([
      client.getCurrentWeather(1.376, 103.851),
      client.getCurrentWeather(1.314, 103.96),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(9);
  });

  it('refetches once the cache entry has expired', async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch();
    const client = new SingaporeWeatherClient({ cacheTtlMs: 60_000 });

    await client.getCurrentWeather(1.376, 103.851);
    vi.advanceTimersByTime(60_001);
    await client.getCurrentWeather(1.376, 103.851);

    expect(fetchMock).toHaveBeenCalledTimes(18);
  });

  it('does not cache when cacheTtlMs is 0', async () => {
    const fetchMock = stubFetch();
    const client = new SingaporeWeatherClient({ cacheTtlMs: 0 });

    await client.getCurrentWeather(1.376, 103.851);
    await client.getCurrentWeather(1.376, 103.851);

    expect(fetchMock).toHaveBeenCalledTimes(18);
  });

  it('does not cache a failure: a retry re-requests only the endpoint that failed', async () => {
    // First refresh: uv is rate limited on the request and on its retry. Second refresh: it recovers.
    let uvCalls = 0;
    const fixtures = defaultFixtures();
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      const endpoint = url.slice(url.lastIndexOf('/') + 1);
      if (endpoint === 'uv' && uvCalls++ < 2) return { ok: false, status: 429 };
      return { ok: true, status: 200, json: async () => fixtures[endpoint] };
    });
    vi.stubGlobal('fetch', fetchMock);
    const client = new SingaporeWeatherClient({ rateLimitRetryMs: 0 });

    await expect(client.getCurrentWeather(1.376, 103.851)).rejects.toThrow(/rate limit/i);
    expect(fetchMock).toHaveBeenCalledTimes(10);

    const snapshot = await client.getCurrentWeather(1.376, 103.851);

    // 8 feeds that succeeded are reused; only uv is requested again.
    expect(fetchMock).toHaveBeenCalledTimes(11);
    expect(snapshot.uv_index).toBe(4);
    expect(snapshot.temperature_c).toBe(32.3);
  });

  it('does not cache a 200 response whose body carries an error code', async () => {
    let calls = 0;
    const fixtures = defaultFixtures();
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      const endpoint = url.slice(url.lastIndexOf('/') + 1);
      const body =
        endpoint === 'rainfall' && calls++ === 0
          ? { code: 24, errorMsg: 'Rate limit exceeded' }
          : fixtures[endpoint];
      return { ok: true, status: 200, json: async () => body };
    });
    vi.stubGlobal('fetch', fetchMock);
    const client = new SingaporeWeatherClient();

    await expect(client.getCurrentWeather(1.376, 103.851)).rejects.toThrow('Rate limit exceeded');
    const snapshot = await client.getCurrentWeather(1.376, 103.851);

    expect(snapshot.rainfall_mm).toBe(0);
  });
});
