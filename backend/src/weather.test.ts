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
      items: [
        { date: '2026-12-06', updatedTimestamp, timestamp: '2026-12-06T12:00:00+08:00', readings },
      ],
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

// Shaped like the live GET /v2/real-time/api/twenty-four-hr-forecast response. The regional text
// differs per period and per region so a test can tell which one was picked.
function regionalPeriod(text: string, regions: Record<string, string>, start: string, end: string) {
  return {
    regions: Object.fromEntries(
      Object.entries(regions).map(([name, t]) => [name, { code: 'XX', text: t }]),
    ),
    timePeriod: { text, start, end },
  };
}

const twentyFourHourPayload = {
  code: 0,
  data: {
    records: [
      {
        date: '2026-12-06',
        timestamp: '2026-12-06T11:32:00+08:00',
        updatedTimestamp: '2026-12-06T11:41:16+08:00',
        general: {
          validPeriod: { text: '12 PM 6 Dec to 12 PM 7 Dec' },
          temperature: { high: 35, low: 25, unit: 'Degrees Celsius' },
          relativeHumidity: { high: 95, low: 60, unit: 'Percentage' },
          forecast: { code: 'TL', text: 'Thundery Showers' },
        },
        periods: [
          regionalPeriod(
            'Midday to 6 pm 06 Dec',
            {
              east: 'Thundery Showers',
              west: 'Showers',
              north: 'Cloudy',
              south: 'Fair',
              central: 'Light Rain',
            },
            '2026-12-06T12:00:00+08:00',
            '2026-12-06T18:00:00+08:00',
          ),
          regionalPeriod(
            '6 pm 06 Dec to 6 am 07 Dec',
            {
              east: 'Cloudy',
              west: 'Cloudy',
              north: 'Cloudy',
              south: 'Cloudy',
              central: 'Fair (Night)',
            },
            '2026-12-06T18:00:00+08:00',
            '2026-12-07T06:00:00+08:00',
          ),
        ],
      },
    ],
  },
  errorMsg: '',
};

// Shaped like the live GET https://api.data.gov.sg/v1/environment/4-day-weather-forecast response.
const fourDayPayload = {
  items: [
    {
      update_timestamp: '2026-12-06T05:11:16+08:00',
      timestamp: '2026-12-06T05:02:00+08:00',
      forecasts: [
        {
          date: '2026-12-07',
          forecast: 'Afternoon thundery showers',
          temperature: { high: 34, low: 24 },
        },
        { date: '2026-12-08', forecast: 'Fair and warm', temperature: { high: 33, low: 25 } },
        { date: '2026-12-09', forecast: 'Cloudy', temperature: { high: 32, low: 24 } },
        { date: '2026-12-10', forecast: 'Light rain', temperature: { high: 31, low: 23 } },
      ],
    },
  ],
};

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
    'twenty-four-hr-forecast': twentyFourHourPayload,
    '4-day-weather-forecast': fourDayPayload,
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

describe('SingaporeWeatherClient.getForecastAreas', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('maps named label points and ignores invalid metadata', async () => {
    stubFetch({
      'two-hr-forecast': {
        code: 0,
        data: {
          area_metadata: [
            ...twoHourPayload.data.area_metadata,
            null,
            {},
            { name: 'Missing' },
            { name: 'Blank', label_location: { latitude: '', longitude: 103.8 } },
            { name: 'Null', label_location: { latitude: null, longitude: 103.8 } },
            { name: 'Infinite', label_location: { latitude: Infinity, longitude: 103.8 } },
            { name: 'Outside', label_location: { latitude: 10, longitude: 103.8 } },
            { name: ' ', label_location: { latitude: 1.3, longitude: 103.8 } },
            { name: 'Numeric', label_location: { latitude: '1.3', longitude: '103.8' } },
          ],
        },
      },
    });
    expect(await new SingaporeWeatherClient().getForecastAreas()).toEqual([
      { name: 'Ang Mo Kio', latitude: 1.375, longitude: 103.839 },
      { name: 'Bedok', latitude: 1.321, longitude: 103.924 },
      { name: 'Jurong West', latitude: 1.34039, longitude: 103.705 },
      { name: 'Numeric', latitude: 1.3, longitude: 103.8 },
    ]);
  });

  it('shares the two-hour feed with the subsequent snapshot', async () => {
    const mock = stubFetch();
    const client = new SingaporeWeatherClient();
    await client.getForecastAreas();
    await client.getCurrentWeather(1.375, 103.839);
    expect(requestedUrls(mock).filter((url) => url.endsWith('/two-hr-forecast'))).toHaveLength(1);
  });

  it.each([
    null,
    {},
    { code: 0, data: { area_metadata: [] } },
    { code: 0, data: { area_metadata: [null, {}, { name: 'Missing coordinates' }] } },
    { code: 24, errorMsg: 'Provider unavailable' },
    { status: 503 },
    new TypeError('Network failure'),
  ])('rejects an unusable lookup and refetches on deliberate retry (%#)', async (payload) => {
    stubFetch({ 'two-hr-forecast': payload });
    const client = new SingaporeWeatherClient();
    await expect(client.getForecastAreas()).rejects.toBeInstanceOf(WeatherProviderError);
    const recoveredFetch = stubFetch();
    expect(await client.getForecastAreas()).toHaveLength(3);
    expect(recoveredFetch).toHaveBeenCalledTimes(1);
  });

  it('preserves the single rate-limit retry for an area lookup', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 429 })
      .mockResolvedValueOnce({ ok: true, json: async () => twoHourPayload });
    vi.stubGlobal('fetch', fetchMock);
    const client = new SingaporeWeatherClient({ rateLimitRetryMs: 0 });
    expect(await client.getForecastAreas()).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await client.getForecastAreas();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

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
    stubFetch({
      'two-hr-forecast': { ...twoHourPayload, data: { ...twoHourPayload.data, area_metadata: [] } },
    });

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
        ...[
          'air-temperature',
          'relative-humidity',
          'rainfall',
          'wind-speed',
          'wind-direction',
          'uv',
          'psi',
          'pm25',
          'two-hr-forecast',
          'twenty-four-hr-forecast',
        ].map((endpoint) => `${BASE}/${endpoint}`),
        // The 4-day forecast is only served by the v1 API on a different host.
        'https://api.data.gov.sg/v1/environment/4-day-weather-forecast',
      ].sort(),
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
    'twenty-four-hr-forecast',
    '4-day-weather-forecast',
  ])('rejects the whole refresh when %s is rate limited', async (endpoint) => {
    stubFetch({ [endpoint]: { status: 429 } });

    await expect(
      new SingaporeWeatherClient({ rateLimitRetryMs: 0 }).getCurrentWeather(1.35, 103.85),
    ).rejects.toThrow(/rate limit/i);
  });

  it('retries a 429 once after the delay and succeeds if the provider recovers', async () => {
    // The keyless API 429s part of an 11-request burst and says "try again in 10 seconds".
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

    expect(fetchMock).toHaveBeenCalledTimes(12);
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
    expect(fetchMock).toHaveBeenCalledTimes(11);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ uv_index: 4 });
    expect(fetchMock).toHaveBeenCalledTimes(12);
  });

  it('does not retry non-429 failures', async () => {
    const fetchMock = stubFetch({ uv: { status: 500 } });

    await expect(
      new SingaporeWeatherClient({ rateLimitRetryMs: 0 }).getCurrentWeather(1.35, 103.85),
    ).rejects.toThrow('HTTP 500');

    expect(fetchMock).toHaveBeenCalledTimes(11);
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
    'twenty-four-hr-forecast',
    '4-day-weather-forecast',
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

describe('SingaporeWeatherClient.getCurrentWeather (24-hour and 4-day forecasts)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fills the forecast low and high from the 24-hour forecast', async () => {
    stubFetch();

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.forecast_low_c).toBe(25);
    expect(snapshot.forecast_high_c).toBe(35);
  });

  it("fills the hourly periods with the nearest region's text for each period", async () => {
    stubFetch();

    // Ang Mo Kio is nearest the "central" region.
    const central = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);
    expect(central.forecast_periods).toEqual([
      { label: 'Midday to 6 pm 06 Dec', forecast: 'Light Rain' },
      { label: '6 pm 06 Dec to 6 am 07 Dec', forecast: 'Fair (Night)' },
    ]);

    // Bedok is nearest the "east" region.
    const east = await new SingaporeWeatherClient().getCurrentWeather(1.314, 103.96);
    expect(east.forecast_periods).toEqual([
      { label: 'Midday to 6 pm 06 Dec', forecast: 'Thundery Showers' },
      { label: '6 pm 06 Dec to 6 am 07 Dec', forecast: 'Cloudy' },
    ]);
  });

  it('falls back to the central region text when the nearest region has none', async () => {
    const payload = structuredClone(twentyFourHourPayload);
    delete (payload.data.records[0].periods[0].regions as Record<string, unknown>).east;
    stubFetch({ 'twenty-four-hr-forecast': payload });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.314, 103.96);

    expect(snapshot.forecast_periods[0]).toEqual({
      label: 'Midday to 6 pm 06 Dec',
      forecast: 'Light Rain',
    });
  });

  it('drops a period that has no label or no text', async () => {
    const payload = structuredClone(twentyFourHourPayload);
    payload.data.records[0].periods[1].timePeriod.text = '';
    stubFetch({ 'twenty-four-hr-forecast': payload });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.forecast_periods).toHaveLength(1);
  });

  it('fills the daily forecast with the date, text and temperature range', async () => {
    stubFetch();

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.daily_forecast).toEqual([
      {
        date: '2026-12-07',
        forecast: 'Afternoon thundery showers',
        temperature_low_c: 24,
        temperature_high_c: 34,
      },
      {
        date: '2026-12-08',
        forecast: 'Fair and warm',
        temperature_low_c: 25,
        temperature_high_c: 33,
      },
      { date: '2026-12-09', forecast: 'Cloudy', temperature_low_c: 24, temperature_high_c: 32 },
      { date: '2026-12-10', forecast: 'Light rain', temperature_low_c: 23, temperature_high_c: 31 },
    ]);
  });

  it('keeps a genuine 0 degree temperature rather than treating it as missing', async () => {
    const payload = structuredClone(twentyFourHourPayload);
    payload.data.records[0].general.temperature = { high: 0, low: 0, unit: 'Degrees Celsius' };
    stubFetch({ 'twenty-four-hr-forecast': payload });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.forecast_low_c).toBe(0);
    expect(snapshot.forecast_high_c).toBe(0);
  });

  it('treats a missing 24-hour temperature as null, not 0', async () => {
    const payload = structuredClone(twentyFourHourPayload) as {
      data: { records: Array<{ general: object }> };
    };
    payload.data.records[0].general = {};
    stubFetch({ 'twenty-four-hr-forecast': payload });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.forecast_low_c).toBeNull();
    expect(snapshot.forecast_high_c).toBeNull();
  });

  it('treats a null temperature in the 4-day forecast as null, not 0', async () => {
    const payload = structuredClone(fourDayPayload);
    (payload.items[0].forecasts[0] as { temperature: unknown }).temperature = {
      high: null,
      low: '',
    };
    stubFetch({ '4-day-weather-forecast': payload });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.daily_forecast[0]).toMatchObject({
      date: '2026-12-07',
      temperature_low_c: null,
      temperature_high_c: null,
    });
  });

  it('drops a 4-day entry that has no date or no forecast text', async () => {
    const payload = structuredClone(fourDayPayload);
    payload.items[0].forecasts[1].forecast = '';
    stubFetch({ '4-day-weather-forecast': payload });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot.daily_forecast.map((day) => day.date)).toEqual([
      '2026-12-07',
      '2026-12-09',
      '2026-12-10',
    ]);
  });

  it('returns empty forecasts, not an error, when the forecast feeds are empty', async () => {
    stubFetch({
      'twenty-four-hr-forecast': { code: 0, data: { records: [] }, errorMsg: '' },
      '4-day-weather-forecast': { items: [] },
    });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.376, 103.851);

    expect(snapshot).toMatchObject({
      forecast_low_c: null,
      forecast_high_c: null,
      forecast_periods: [],
      daily_forecast: [],
      // The other metrics still come through, so one empty feed does not blank the snapshot.
      temperature_c: 32.3,
    });
  });

  it('rejects when the 24-hour forecast returns an error body', async () => {
    stubFetch({ 'twenty-four-hr-forecast': { code: 5, errorMsg: '24-hour forecast unavailable' } });

    await expect(new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85)).rejects.toThrow(
      '24-hour forecast unavailable',
    );
  });

  it('rejects when the 4-day forecast returns an error body', async () => {
    stubFetch({ '4-day-weather-forecast': { code: 5, errorMsg: '4-day forecast unavailable' } });

    await expect(new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85)).rejects.toThrow(
      '4-day forecast unavailable',
    );
  });

  it('serves a second location from the cache instead of re-requesting both forecasts', async () => {
    const fetchMock = stubFetch();
    const client = new SingaporeWeatherClient();

    await client.getCurrentWeather(1.376, 103.851);
    const east = await client.getCurrentWeather(1.314, 103.96);

    expect(
      requestedUrls(fetchMock).filter((url) =>
        /(twenty-four-hr-forecast|4-day-weather-forecast)$/.test(url),
      ),
    ).toHaveLength(2);
    expect(east.forecast_periods[0].forecast).toBe('Thundery Showers');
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
    expect(fetchMock).toHaveBeenCalledTimes(11);

    // A different location still gets its own nearest-station values from the cached feeds.
    const east = await client.getCurrentWeather(1.314, 103.96);
    expect(fetchMock).toHaveBeenCalledTimes(11);
    expect(east.temperature_c).toBe(30.1);
  });

  it('shares one request between concurrent refreshes', async () => {
    const fetchMock = stubFetch();
    const client = new SingaporeWeatherClient();

    await Promise.all([
      client.getCurrentWeather(1.376, 103.851),
      client.getCurrentWeather(1.314, 103.96),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(11);
  });

  it('refetches once the cache entry has expired', async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch();
    const client = new SingaporeWeatherClient({ cacheTtlMs: 60_000 });

    await client.getCurrentWeather(1.376, 103.851);
    vi.advanceTimersByTime(60_001);
    await client.getCurrentWeather(1.376, 103.851);

    expect(fetchMock).toHaveBeenCalledTimes(22);
  });

  it('does not cache when cacheTtlMs is 0', async () => {
    const fetchMock = stubFetch();
    const client = new SingaporeWeatherClient({ cacheTtlMs: 0 });

    await client.getCurrentWeather(1.376, 103.851);
    await client.getCurrentWeather(1.376, 103.851);

    expect(fetchMock).toHaveBeenCalledTimes(22);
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
    expect(fetchMock).toHaveBeenCalledTimes(12);

    const snapshot = await client.getCurrentWeather(1.376, 103.851);

    // 10 feeds that succeeded are reused; only uv is requested again.
    expect(fetchMock).toHaveBeenCalledTimes(13);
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
