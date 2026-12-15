import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-test-'));
    process.env.DATABASE_PATH = join(tempDir, 'weather.db');
    process.env.LOG_LEVEL = 'silent';

    const { createApp } = await import('../server.js');
    app = await createApp({
      serveFrontend: false,
      enableRequestLogging: false,
      weatherClient: {
        async getForecastAreas() {
          return [{ name: 'Bishan', latitude: 1.35, longitude: 103.85 }];
        },
        async getCurrentWeather() {
          return weather;
        },
      },
    });
  });

  afterAll(async () => {
    const { closeDatabase } = await import('../db.js');
    closeDatabase();
    await rm(tempDir, { recursive: true, force: true });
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
