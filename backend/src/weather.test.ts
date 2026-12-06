import { afterEach, describe, expect, it, vi } from 'vitest';
import { SingaporeWeatherClient, WeatherProviderError } from './weather.js';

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

function stubFetch(response: Partial<Response> & { json?: () => Promise<unknown> }) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, ...response });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('SingaporeWeatherClient.getCurrentWeather (two-hr-forecast)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requests the two-hr-forecast endpoint', async () => {
    const fetchMock = stubFetch({ json: async () => twoHourPayload });

    await new SingaporeWeatherClient().getCurrentWeather(1.375, 103.839);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api-open.data.gov.sg/v2/real-time/api/two-hr-forecast',
    );
  });

  it('maps the nearest area forecast onto the snapshot', async () => {
    stubFetch({ json: async () => twoHourPayload });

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
      json: async () => ({
        ...twoHourPayload,
        data: { ...twoHourPayload.data, area_metadata: [] },
      }),
    });

    const snapshot = await new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85);

    expect(snapshot.area).toBe('Ang Mo Kio');
    expect(snapshot.condition).toBe('Partly Cloudy (Day)');
  });

  it('sends the API key when configured', async () => {
    const fetchMock = stubFetch({ json: async () => twoHourPayload });

    await new SingaporeWeatherClient({ apiKey: 'secret' }).getCurrentWeather(1.35, 103.85);

    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'x-api-key': 'secret' });
  });

  it('rejects with a rate-limit error on HTTP 429 instead of returning an empty snapshot', async () => {
    stubFetch({ ok: false, status: 429 });

    await expect(new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85)).rejects.toThrow(
      /rate limit/i,
    );
  });

  it('rejects with WeatherProviderError when the provider is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    await expect(
      new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85),
    ).rejects.toBeInstanceOf(WeatherProviderError);
  });

  it('rejects when the response has no forecast items', async () => {
    stubFetch({ json: async () => ({ code: 0, data: { area_metadata: [], items: [] } }) });

    await expect(new SingaporeWeatherClient().getCurrentWeather(1.35, 103.85)).rejects.toThrow(
      'Forecast response has no items',
    );
  });
});
