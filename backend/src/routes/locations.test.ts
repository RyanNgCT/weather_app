import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WeatherClient } from './locations.js';
import type { WeatherSnapshot } from '../weather.js';

const weather: WeatherSnapshot = {
  condition: 'Cloudy',
  observed_at: '2026-05-04T00:00:00Z',
  source: 'test',
  area: 'Bishan',
  valid_period_text: 'Now',
  temperature_c: 29,
  humidity_percent: 80,
  rainfall_mm: 0,
  wind_speed_knots: 4,
  wind_direction_degrees: 180,
  forecast_low_c: 25,
  forecast_high_c: 32,
  uv_index: 7,
  psi_twenty_four_hourly: 42,
  pm25_one_hourly: 9,
  air_quality_region: 'central',
  forecast_periods: [{ label: 'Now', forecast: 'Cloudy' }],
  daily_forecast: [
    { date: '2026-05-04', forecast: 'Cloudy', temperature_low_c: 25, temperature_high_c: 32 },
  ],
};

describe('locations API', () => {
  let tempDir: string;
  let app: Awaited<ReturnType<typeof import('../server.js').createApp>>;
  const weatherClient = {
    getForecastAreas: vi.fn<WeatherClient['getForecastAreas']>(),
    getCurrentWeather: vi.fn<WeatherClient['getCurrentWeather']>(),
  };

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-test-'));
    vi.stubEnv('DATABASE_PATH', join(tempDir, 'weather.db'));
    vi.stubEnv('LOG_LEVEL', 'silent');

    const { createApp } = await import('../server.js');
    app = await createApp({
      serveFrontend: false,
      enableRequestLogging: false,
      weatherClient,
    });
  });

  beforeEach(async () => {
    const { resetStore } = await import('../db.js');
    await resetStore();
    weatherClient.getForecastAreas
      .mockReset()
      .mockResolvedValue([{ name: 'Bishan', latitude: 1.35, longitude: 103.85 }]);
    weatherClient.getCurrentWeather.mockReset().mockResolvedValue(weather);
  });

  afterAll(async () => {
    const { closeDatabase } = await import('../db.js');
    await closeDatabase();
    await rm(tempDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  describe('GET /api/locations', () => {
    it('returns an empty list without fetching weather', async () => {
      const response = await request(app).get('/api/locations').expect(200);

      expect(response.body).toEqual({ locations: [] });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect(weatherClient.getForecastAreas).not.toHaveBeenCalled();
    });

    it('lists complete saved snapshots newest first without refreshing them', async () => {
      const first = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.3, longitude: 103.8 })
        .expect(201);
      const second = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.4, longitude: 103.9 })
        .expect(201);
      weatherClient.getCurrentWeather.mockClear();

      const response = await request(app).get('/api/locations').expect(200);

      expect(response.body).toEqual({ locations: [second.body, first.body] });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect(weatherClient.getForecastAreas).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/locations/:id', () => {
    it('returns the complete saved location without fetching weather', async () => {
      const created = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.35, longitude: 103.85 })
        .expect(201);
      weatherClient.getCurrentWeather.mockClear();

      const response = await request(app).get(`/api/locations/${created.body.id}`).expect(200);

      expect(response.body).toEqual(created.body);
      expect(response.body).toEqual({
        id: expect.any(Number),
        latitude: 1.35,
        longitude: 103.85,
        created_at: expect.any(String),
        weather,
      });
      expect(Number.isNaN(Date.parse(response.body.created_at))).toBe(false);
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect(weatherClient.getForecastAreas).not.toHaveBeenCalled();
    });

    it.each(['99999', 'abc', '0', '-1', '1.5'])('returns 404 for missing id %s', async (id) => {
      const response = await request(app).get(`/api/locations/${id}`).expect(404);

      expect(response.body).toEqual({ detail: 'Location not found' });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/locations', () => {
    it.each([
      {},
      { latitude: 1.35 },
      { longitude: 103.85 },
      { latitude: 'north', longitude: 103.85 },
      { latitude: 1.35, longitude: 'east' },
      { latitude: {}, longitude: 103.85 },
    ])('rejects missing or non-numeric coordinates: %j', async (body) => {
      const response = await request(app).post('/api/locations').send(body).expect(422);

      expect(response.body).toEqual({ detail: 'latitude and longitude are required' });
      expect((await request(app).get('/api/locations').expect(200)).body).toEqual({
        locations: [],
      });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
    });

    it.each([
      { latitude: 1.0999, longitude: 103.85 },
      { latitude: 1.5001, longitude: 103.85 },
      { latitude: 1.35, longitude: 103.5999 },
      { latitude: 1.35, longitude: 104.1001 },
      { latitude: null, longitude: 103.85 },
      { latitude: 1.35, longitude: null },
      { latitude: 'Infinity', longitude: 103.85 },
      { latitude: 1.35, longitude: '-Infinity' },
    ])('rejects coordinates outside Singapore: %j', async (body) => {
      const response = await request(app).post('/api/locations').send(body).expect(422);

      expect(response.body).toEqual({
        detail: 'Coordinates must be within Singapore (lat 1.1-1.5, lon 103.6-104.1)',
      });
      expect((await request(app).get('/api/locations').expect(200)).body).toEqual({
        locations: [],
      });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
    });

    it.each([
      { latitude: 1.1, longitude: 103.6 },
      { latitude: 1.1, longitude: 104.1 },
      { latitude: 1.5, longitude: 103.6 },
      { latitude: 1.5, longitude: 104.1 },
    ])('accepts inclusive Singapore boundaries: %j', async (coordinates) => {
      const response = await request(app).post('/api/locations').send(coordinates).expect(201);

      expect(response.body).toMatchObject({ ...coordinates, weather });
      expect(weatherClient.getCurrentWeather).toHaveBeenCalledExactlyOnceWith(
        coordinates.latitude,
        coordinates.longitude,
      );
    });

    it('returns a detail error for duplicates without refreshing or changing the saved location', async () => {
      const coordinates = { latitude: 1.35, longitude: 103.85 };
      const created = await request(app).post('/api/locations').send(coordinates).expect(201);
      weatherClient.getCurrentWeather.mockClear();

      const response = await request(app).post('/api/locations').send(coordinates).expect(409);

      expect(response.body).toEqual({ detail: 'Location already exists' });
      expect((await request(app).get('/api/locations').expect(200)).body).toEqual({
        locations: [created.body],
      });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
    });

    it('returns a sanitized 500 for an unexpected weather error', async () => {
      weatherClient.getCurrentWeather.mockRejectedValueOnce(new Error('Private provider details'));

      const response = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.35, longitude: 103.85 })
        .expect(500);

      expect(response.body).toEqual({ detail: 'Internal server error' });
    });
  });

  describe('GET /api/forecast-areas', () => {
    it('returns an empty area list when the provider has no areas', async () => {
      weatherClient.getForecastAreas.mockResolvedValueOnce([]);

      const response = await request(app).get('/api/forecast-areas').expect(200);

      expect(response.body).toEqual({ areas: [] });
      expect(weatherClient.getForecastAreas).toHaveBeenCalledExactlyOnceWith();
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
    });

    it('returns a sanitized 500 for an unexpected provider error without writing locations', async () => {
      weatherClient.getForecastAreas.mockRejectedValueOnce(new Error('Private provider details'));

      const response = await request(app).get('/api/forecast-areas').expect(500);

      expect(response.body).toEqual({ detail: 'Internal server error' });
      expect((await request(app).get('/api/locations').expect(200)).body).toEqual({
        locations: [],
      });
    });
  });

  it('lists named numeric forecast areas without writing locations', async () => {
    const before = await request(app).get('/api/locations');
    const response = await request(app).get('/api/forecast-areas').expect(200);
    expect(response.body).toEqual({
      areas: [{ name: 'Bishan', latitude: 1.35, longitude: 103.85 }],
    });
    expect((await request(app).get('/api/locations')).body).toEqual(before.body);
  });

  it('refreshes weather when a location is created', async () => {
    const response = await request(app)
      .post('/api/locations')
      .send({ latitude: 1.35, longitude: 103.85 })
      .expect(201);

    expect(response.body).toMatchObject({
      id: 1,
      latitude: 1.35,
      longitude: 103.85,
      weather: {
        condition: 'Cloudy',
        area: 'Bishan',
        temperature_c: 29,
      },
    });

    const listResponse = await request(app).get('/api/locations').expect(200);
    expect(listResponse.body.locations).toHaveLength(1);
    expect(listResponse.body.locations[0].weather.condition).toBe('Cloudy');
  });

  it('keeps different coordinates with the same forecast name distinct and rejects only exact duplicates', async () => {
    const point = { latitude: 1.352, longitude: 103.852 };
    const label = { latitude: 1.353, longitude: 103.853 };
    const manual = await request(app).post('/api/locations').send(point).expect(201);
    const canonical = await request(app).post('/api/locations').send(label).expect(201);
    expect(manual.body.weather.area).toBe(canonical.body.weather.area);
    await request(app).post('/api/locations').send(label).expect(409);
    const { body } = await request(app).get('/api/locations').expect(200);
    expect(
      body.locations.filter(
        (location: { latitude: number; longitude: number }) =>
          location.latitude === label.latitude && location.longitude === label.longitude,
      ),
    ).toHaveLength(1);
    expect(body.locations.some((location: { id: number }) => location.id === manual.body.id)).toBe(
      true,
    );
  });

  it('returns a detail error without writing on failed lookup but keeps a creation after failed weather refresh', async () => {
    const { createApp } = await import('../server.js');
    const { WeatherProviderError } = await import('../weather.js');
    const failingApp = await createApp({
      serveFrontend: false,
      enableRequestLogging: false,
      weatherClient: {
        async getForecastAreas() {
          throw new WeatherProviderError('Provider unavailable');
        },
        async getCurrentWeather() {
          throw new WeatherProviderError('Provider unavailable');
        },
      },
    });
    const before = await request(app).get('/api/locations');
    const lookup = await request(failingApp).get('/api/forecast-areas').expect(502);
    expect(lookup.body).toEqual({ detail: 'Provider unavailable' });
    expect((await request(app).get('/api/locations')).body).toEqual(before.body);

    const created = await request(failingApp)
      .post('/api/locations')
      .send({ latitude: 1.36, longitude: 103.86 })
      .expect(201);
    expect(created.body.weather.source).toBe('not-refreshed');
    expect((await request(app).get(`/api/locations/${created.body.id}`).expect(200)).body).toEqual(
      created.body,
    );
  });

  describe('POST /api/locations/:id/refresh', () => {
    it('replaces the complete snapshot for only the requested location', async () => {
      const created = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.35, longitude: 103.85 })
        .expect(201);
      const other = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.4, longitude: 103.9 })
        .expect(201);
      const updatedWeather: WeatherSnapshot = {
        ...weather,
        condition: 'Rain',
        observed_at: '2026-05-04T01:00:00Z',
        temperature_c: 26,
        rainfall_mm: 12,
        uv_index: null,
        forecast_periods: [],
        daily_forecast: [],
      };
      weatherClient.getCurrentWeather.mockClear().mockResolvedValueOnce(updatedWeather);

      const response = await request(app)
        .post(`/api/locations/${created.body.id}/refresh`)
        .expect(200);

      expect(response.body).toEqual({ ...created.body, weather: updatedWeather });
      expect(weatherClient.getCurrentWeather).toHaveBeenCalledExactlyOnceWith(1.35, 103.85);
      expect(
        (await request(app).get(`/api/locations/${created.body.id}`).expect(200)).body,
      ).toEqual(response.body);
      expect((await request(app).get(`/api/locations/${other.body.id}`).expect(200)).body).toEqual(
        other.body,
      );
    });

    it.each(['99999', 'abc', '0', '-1', '1.5'])('returns 404 for missing id %s', async (id) => {
      const response = await request(app).post(`/api/locations/${id}/refresh`).expect(404);

      expect(response.body).toEqual({ detail: 'Location not found' });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
    });

    it('returns a sanitized 500 and preserves the saved snapshot for unexpected errors', async () => {
      const created = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.35, longitude: 103.85 })
        .expect(201);
      weatherClient.getCurrentWeather.mockRejectedValueOnce(new Error('Private provider details'));

      const response = await request(app)
        .post(`/api/locations/${created.body.id}/refresh`)
        .expect(500);

      expect(response.body).toEqual({ detail: 'Internal server error' });
      expect(
        (await request(app).get(`/api/locations/${created.body.id}`).expect(200)).body,
      ).toEqual(created.body);
    });

    it('returns 502 and keeps the last good snapshot when the provider fails', async () => {
      const created = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.33, longitude: 103.83 })
        .expect(201);

      const { createApp } = await import('../server.js');
      const { WeatherProviderError } = await import('../weather.js');
      const failingApp = await createApp({
        serveFrontend: false,
        enableRequestLogging: false,
        weatherClient: {
          async getForecastAreas() {
            return [];
          },
          async getCurrentWeather() {
            throw new WeatherProviderError('Weather provider rate limit reached (HTTP 429)');
          },
        },
      });

      const response = await request(failingApp)
        .post(`/api/locations/${created.body.id}/refresh`)
        .expect(502);
      expect(response.body).toEqual({ detail: 'Weather provider rate limit reached (HTTP 429)' });

      const after = await request(app).get(`/api/locations/${created.body.id}`).expect(200);
      expect(after.body.weather).toEqual(created.body.weather);
    });
  });

  describe('DELETE /api/locations/:id', () => {
    it('deletes a location and returns 204', async () => {
      const created = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.3, longitude: 103.8 })
        .expect(201);

      await request(app).delete(`/api/locations/${created.body.id}`).expect(204);

      await request(app).get(`/api/locations/${created.body.id}`).expect(404);
      const listResponse = await request(app).get('/api/locations').expect(200);
      const ids = listResponse.body.locations.map((location: { id: number }) => location.id);
      expect(ids).not.toContain(created.body.id);
    });

    it('only deletes the requested location', async () => {
      const keep = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.4, longitude: 103.9 })
        .expect(201);
      const remove = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.2, longitude: 103.7 })
        .expect(201);

      await request(app).delete(`/api/locations/${remove.body.id}`).expect(204);

      await request(app).get(`/api/locations/${keep.body.id}`).expect(200);
      await request(app).get(`/api/locations/${remove.body.id}`).expect(404);
    });

    it('allows the same coordinates to be added again after deletion', async () => {
      const first = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.25, longitude: 103.95 })
        .expect(201);
      await request(app)
        .post('/api/locations')
        .send({ latitude: 1.25, longitude: 103.95 })
        .expect(409);

      await request(app).delete(`/api/locations/${first.body.id}`).expect(204);

      await request(app)
        .post('/api/locations')
        .send({ latitude: 1.25, longitude: 103.95 })
        .expect(201);
    });

    it('returns 404 for a location that does not exist', async () => {
      const response = await request(app).delete('/api/locations/99999').expect(404);
      expect(response.body).toEqual({ detail: 'Location not found' });
    });

    it('returns 404 when the location was already deleted', async () => {
      const created = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.45, longitude: 103.65 })
        .expect(201);

      await request(app).delete(`/api/locations/${created.body.id}`).expect(204);
      await request(app).delete(`/api/locations/${created.body.id}`).expect(404);
    });

    it('returns 404 for a non-numeric id', async () => {
      await request(app).delete('/api/locations/abc').expect(404);
    });

    it('does not let non-canonical ids alias a real location', async () => {
      const created = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.15, longitude: 103.75 })
        .expect(201);
      const id = created.body.id;

      for (const alias of [`${id}.0`, `${id}e0`, `+${id}`, `%20${id}%20`, `0x${id.toString(16)}`]) {
        await request(app).delete(`/api/locations/${alias}`).expect(404);
      }

      await request(app).get(`/api/locations/${id}`).expect(200);
    });
  });
});
