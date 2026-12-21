import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalAdapter } from '../dbAdapter.js';
import type { WeatherSnapshot } from '../weather.js';
import type { WeatherClient } from './locations.js';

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

const BISHAN = { latitude: 1.35, longitude: 103.85 };

describe('locations API', () => {
  let tempDir: string;
  let databasePath: string;
  let app: Awaited<ReturnType<typeof import('../server.js').createApp>>;
  let visitor: ReturnType<typeof request.agent>;
  const weatherClient = {
    getForecastAreas: vi.fn<WeatherClient['getForecastAreas']>(),
    getCurrentWeather: vi.fn<WeatherClient['getCurrentWeather']>(),
  };

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-test-'));
    databasePath = join(tempDir, 'weather.db');
    vi.stubEnv('DATABASE_PATH', databasePath);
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
    visitor = request.agent(app);
  });

  afterAll(async () => {
    const { closeDatabase } = await import('../db.js');
    await closeDatabase();
    await rm(tempDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  async function readLocationOwnership(): Promise<
    Array<{ id: number; visitorId: number | null; latitude: number; longitude: number }>
  > {
    const adapter = createLocalAdapter(databasePath);
    try {
      const result = await adapter.query(
        'SELECT id, visitor_id, latitude, longitude FROM locations ORDER BY id',
        [],
        'all',
      );
      return (result.rows as unknown[][]).map((row) => {
        const [id, visitorId, latitude, longitude] = row as [number, number | null, number, number];
        return {
          id: Number(id),
          visitorId: visitorId === null ? null : Number(visitorId),
          latitude: Number(latitude),
          longitude: Number(longitude),
        };
      });
    } finally {
      await adapter.close();
    }
  }

  async function insertLegacyLocation(latitude: number, longitude: number): Promise<number> {
    const adapter = createLocalAdapter(databasePath);
    try {
      await adapter.query(
        `INSERT INTO locations (visitor_id, latitude, longitude, created_at, forecast_periods, daily_forecast)
         VALUES (NULL, ?, ?, ?, '[]', '[]')`,
        [latitude, longitude, '2026-01-01T00:00:00'],
        'run',
      );
      const result = await adapter.query(
        'SELECT id FROM locations WHERE visitor_id IS NULL AND latitude = ? AND longitude = ? ORDER BY id DESC LIMIT 1',
        [latitude, longitude],
        'get',
      );
      return Number((result.rows as unknown[])[0]);
    } finally {
      await adapter.close();
    }
  }

  describe('GET /api/locations', () => {
    it('returns an empty list without fetching weather', async () => {
      const response = await visitor.get('/api/locations').expect(200);

      expect(response.body).toEqual({ locations: [] });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect(weatherClient.getForecastAreas).not.toHaveBeenCalled();
    });

    it('lists complete saved snapshots newest first without refreshing them', async () => {
      const first = await visitor
        .post('/api/locations')
        .send({ latitude: 1.3, longitude: 103.8 })
        .expect(201);
      const second = await visitor
        .post('/api/locations')
        .send({ latitude: 1.4, longitude: 103.9 })
        .expect(201);
      weatherClient.getCurrentWeather.mockClear();

      const response = await visitor.get('/api/locations').expect(200);

      expect(response.body).toEqual({ locations: [second.body, first.body] });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect(weatherClient.getForecastAreas).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/locations/:id', () => {
    it('returns the complete saved location without fetching weather', async () => {
      const created = await visitor.post('/api/locations').send(BISHAN).expect(201);
      weatherClient.getCurrentWeather.mockClear();

      const response = await visitor.get(`/api/locations/${created.body.id}`).expect(200);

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
      const response = await visitor.get(`/api/locations/${id}`).expect(404);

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
      const response = await visitor.post('/api/locations').send(body).expect(422);

      expect(response.body).toEqual({ detail: 'latitude and longitude are required' });
      expect((await visitor.get('/api/locations').expect(200)).body).toEqual({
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
      const response = await visitor.post('/api/locations').send(body).expect(422);

      expect(response.body).toEqual({
        detail: 'Coordinates must be within Singapore (lat 1.1-1.5, lon 103.6-104.1)',
      });
      expect((await visitor.get('/api/locations').expect(200)).body).toEqual({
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
      const response = await visitor.post('/api/locations').send(coordinates).expect(201);

      expect(response.body).toMatchObject({ ...coordinates, weather });
      expect(weatherClient.getCurrentWeather).toHaveBeenCalledExactlyOnceWith(
        coordinates.latitude,
        coordinates.longitude,
      );
    });

    it('returns a detail error for duplicates without refreshing or changing the saved location', async () => {
      const coordinates = BISHAN;
      const created = await visitor.post('/api/locations').send(coordinates).expect(201);
      weatherClient.getCurrentWeather.mockClear();

      const response = await visitor.post('/api/locations').send(coordinates).expect(409);

      expect(response.body).toEqual({ detail: 'Location already exists' });
      expect((await visitor.get('/api/locations').expect(200)).body).toEqual({
        locations: [created.body],
      });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
    });

    it('returns a sanitized 500 for an unexpected weather error', async () => {
      weatherClient.getCurrentWeather.mockRejectedValueOnce(new Error('Private provider details'));

      const response = await visitor.post('/api/locations').send(BISHAN).expect(500);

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
      expect((await visitor.get('/api/locations').expect(200)).body).toEqual({
        locations: [],
      });
    });
  });

  it('lists named numeric forecast areas without writing locations', async () => {
    const before = await visitor.get('/api/locations');
    const response = await request(app).get('/api/forecast-areas').expect(200);
    expect(response.body).toEqual({
      areas: [{ name: 'Bishan', latitude: 1.35, longitude: 103.85 }],
    });
    expect((await visitor.get('/api/locations')).body).toEqual(before.body);
  });

  it('refreshes weather when a location is created', async () => {
    const response = await visitor.post('/api/locations').send(BISHAN).expect(201);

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

    const listResponse = await visitor.get('/api/locations').expect(200);
    expect(listResponse.body.locations).toHaveLength(1);
    expect(listResponse.body.locations[0].weather.condition).toBe('Cloudy');
  });

  it('keeps different coordinates with the same forecast name distinct and rejects only exact duplicates', async () => {
    const point = { latitude: 1.352, longitude: 103.852 };
    const label = { latitude: 1.353, longitude: 103.853 };
    const manual = await visitor.post('/api/locations').send(point).expect(201);
    const canonical = await visitor.post('/api/locations').send(label).expect(201);
    expect(manual.body.weather.area).toBe(canonical.body.weather.area);
    await visitor.post('/api/locations').send(label).expect(409);
    const { body } = await visitor.get('/api/locations').expect(200);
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
    const before = await visitor.get('/api/locations');
    const sessionCookie = getSessionCookie(before);
    const lookup = await request(failingApp).get('/api/forecast-areas').expect(502);
    expect(lookup.body).toEqual({ detail: 'Provider unavailable' });
    expect((await visitor.get('/api/locations')).body).toEqual(before.body);

    const created = await request(failingApp)
      .post('/api/locations')
      .set('Cookie', sessionCookie)
      .send({ latitude: 1.36, longitude: 103.86 })
      .expect(201);
    expect(created.body.weather.source).toBe('not-refreshed');
    expect((await visitor.get(`/api/locations/${created.body.id}`).expect(200)).body).toEqual(
      created.body,
    );
  });

  describe('POST /api/locations/:id/refresh', () => {
    it('replaces the complete snapshot for only the requested location', async () => {
      const created = await visitor.post('/api/locations').send(BISHAN).expect(201);
      const other = await visitor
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

      const response = await visitor.post(`/api/locations/${created.body.id}/refresh`).expect(200);

      expect(response.body).toEqual({ ...created.body, weather: updatedWeather });
      expect(weatherClient.getCurrentWeather).toHaveBeenCalledExactlyOnceWith(1.35, 103.85);
      expect((await visitor.get(`/api/locations/${created.body.id}`).expect(200)).body).toEqual(
        response.body,
      );
      expect((await visitor.get(`/api/locations/${other.body.id}`).expect(200)).body).toEqual(
        other.body,
      );
    });

    it.each(['99999', 'abc', '0', '-1', '1.5'])('returns 404 for missing id %s', async (id) => {
      const response = await visitor.post(`/api/locations/${id}/refresh`).expect(404);

      expect(response.body).toEqual({ detail: 'Location not found' });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
    });

    it('returns a sanitized 500 and preserves the saved snapshot for unexpected errors', async () => {
      const created = await visitor.post('/api/locations').send(BISHAN).expect(201);
      weatherClient.getCurrentWeather.mockRejectedValueOnce(new Error('Private provider details'));

      const response = await visitor.post(`/api/locations/${created.body.id}/refresh`).expect(500);

      expect(response.body).toEqual({ detail: 'Internal server error' });
      expect((await visitor.get(`/api/locations/${created.body.id}`).expect(200)).body).toEqual(
        created.body,
      );
    });

    it('returns 502 and keeps the last good snapshot when the provider fails', async () => {
      const created = await visitor
        .post('/api/locations')
        .send({ latitude: 1.33, longitude: 103.83 })
        .expect(201);
      const sessionCookie = getSessionCookie(created);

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
        .set('Cookie', sessionCookie)
        .expect(502);
      expect(response.body).toEqual({ detail: 'Weather provider rate limit reached (HTTP 429)' });

      const after = await visitor.get(`/api/locations/${created.body.id}`).expect(200);
      expect(after.body.weather).toEqual(created.body.weather);
    });
  });

  describe('DELETE /api/locations/:id', () => {
    it('deletes a location and returns 204', async () => {
      const created = await visitor
        .post('/api/locations')
        .send({ latitude: 1.3, longitude: 103.8 })
        .expect(201);

      await visitor.delete(`/api/locations/${created.body.id}`).expect(204);

      await visitor.get(`/api/locations/${created.body.id}`).expect(404);
      const listResponse = await visitor.get('/api/locations').expect(200);
      const ids = listResponse.body.locations.map((location: { id: number }) => location.id);
      expect(ids).not.toContain(created.body.id);
    });

    it('only deletes the requested location', async () => {
      const keep = await visitor
        .post('/api/locations')
        .send({ latitude: 1.4, longitude: 103.9 })
        .expect(201);
      const remove = await visitor
        .post('/api/locations')
        .send({ latitude: 1.2, longitude: 103.7 })
        .expect(201);

      await visitor.delete(`/api/locations/${remove.body.id}`).expect(204);

      await visitor.get(`/api/locations/${keep.body.id}`).expect(200);
      await visitor.get(`/api/locations/${remove.body.id}`).expect(404);
    });

    it('allows the same coordinates to be added again after deletion', async () => {
      const first = await visitor
        .post('/api/locations')
        .send({ latitude: 1.25, longitude: 103.95 })
        .expect(201);
      await visitor.post('/api/locations').send({ latitude: 1.25, longitude: 103.95 }).expect(409);

      await visitor.delete(`/api/locations/${first.body.id}`).expect(204);

      await visitor.post('/api/locations').send({ latitude: 1.25, longitude: 103.95 }).expect(201);
    });

    it('returns 404 for a location that does not exist', async () => {
      const response = await visitor.delete('/api/locations/99999').expect(404);
      expect(response.body).toEqual({ detail: 'Location not found' });
    });

    it('returns 404 when the location was already deleted', async () => {
      const created = await visitor
        .post('/api/locations')
        .send({ latitude: 1.45, longitude: 103.65 })
        .expect(201);

      await visitor.delete(`/api/locations/${created.body.id}`).expect(204);
      await visitor.delete(`/api/locations/${created.body.id}`).expect(404);
    });

    it('returns 404 for a non-numeric id', async () => {
      await visitor.delete('/api/locations/abc').expect(404);
    });

    it('does not let non-canonical ids alias a real location', async () => {
      const created = await visitor
        .post('/api/locations')
        .send({ latitude: 1.15, longitude: 103.75 })
        .expect(201);
      const id = created.body.id;

      for (const alias of [`${id}.0`, `${id}e0`, `+${id}`, `%20${id}%20`, `0x${id.toString(16)}`]) {
        await visitor.delete(`/api/locations/${alias}`).expect(404);
      }

      await visitor.get(`/api/locations/${id}`).expect(200);
    });
  });

  describe('visitor ownership and isolation', () => {
    it('lets two visitors save identical Bishan coordinates independently', async () => {
      const visitorA = request.agent(app);
      const visitorB = request.agent(app);

      const savedByA = await visitorA.post('/api/locations').send(BISHAN).expect(201);
      const savedByB = await visitorB.post('/api/locations').send(BISHAN).expect(201);

      expect(savedByA.body).toMatchObject(BISHAN);
      expect(savedByB.body).toMatchObject(BISHAN);
      expect(savedByA.body.id).not.toBe(savedByB.body.id);
      expect(Object.keys(savedByA.body).sort()).toEqual([
        'created_at',
        'id',
        'latitude',
        'longitude',
        'weather',
      ]);

      expect((await visitorA.get('/api/locations').expect(200)).body).toEqual({
        locations: [savedByA.body],
      });
      expect((await visitorB.get('/api/locations').expect(200)).body).toEqual({
        locations: [savedByB.body],
      });
      expect((await visitorA.get(`/api/locations/${savedByA.body.id}`).expect(200)).body).toEqual(
        savedByA.body,
      );
      expect((await visitorB.get(`/api/locations/${savedByB.body.id}`).expect(200)).body).toEqual(
        savedByB.body,
      );
    });

    it("lists only the current visitor's locations", async () => {
      const visitorA = request.agent(app);
      const visitorB = request.agent(app);
      const visitorC = request.agent(app);

      const first = await visitorA
        .post('/api/locations')
        .send({ latitude: 1.3, longitude: 103.8 })
        .expect(201);
      const second = await visitorA
        .post('/api/locations')
        .send({ latitude: 1.4, longitude: 103.9 })
        .expect(201);
      const only = await visitorB.post('/api/locations').send(BISHAN).expect(201);

      expect((await visitorA.get('/api/locations').expect(200)).body).toEqual({
        locations: [second.body, first.body],
      });
      expect((await visitorB.get('/api/locations').expect(200)).body).toEqual({
        locations: [only.body],
      });
      expect((await visitorC.get('/api/locations').expect(200)).body).toEqual({ locations: [] });
    });

    it("returns 404 for another visitor's location on read, refresh, and delete without calling the provider or altering it", async () => {
      const visitorA = request.agent(app);
      const visitorB = request.agent(app);
      const savedByA = await visitorA.post('/api/locations').send(BISHAN).expect(201);
      const locationId = savedByA.body.id as number;
      await visitorB.get('/api/locations').expect(200);
      weatherClient.getCurrentWeather.mockClear();

      const read = await visitorB
        .get(`/api/locations/${locationId}?visitorId=1&visitor_id=1`)
        .expect(404);
      expect(read.body).toEqual({ detail: 'Location not found' });

      const refresh = await visitorB
        .post(`/api/locations/${locationId}/refresh?visitorId=1&visitor_id=1`)
        .expect(404);
      expect(refresh.body).toEqual({ detail: 'Location not found' });

      const deleted = await visitorB
        .delete(`/api/locations/${locationId}?visitorId=1&visitor_id=1`)
        .expect(404);
      expect(deleted.body).toEqual({ detail: 'Location not found' });

      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect((await visitorB.get('/api/locations').expect(200)).body).toEqual({ locations: [] });
      expect((await visitorA.get(`/api/locations/${locationId}`).expect(200)).body).toEqual(
        savedByA.body,
      );
      expect((await visitorA.get('/api/locations').expect(200)).body).toEqual({
        locations: [savedByA.body],
      });
    });

    it('keeps duplicate coordinates within one visitor as 409 without refreshing or changing them while another visitor may save them', async () => {
      const visitorA = request.agent(app);
      const visitorB = request.agent(app);
      const savedByA = await visitorA.post('/api/locations').send(BISHAN).expect(201);
      const savedByB = await visitorB.post('/api/locations').send(BISHAN).expect(201);
      weatherClient.getCurrentWeather.mockClear();

      const duplicate = await visitorA.post('/api/locations').send(BISHAN).expect(409);

      expect(duplicate.body).toEqual({ detail: 'Location already exists' });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect((await visitorA.get('/api/locations').expect(200)).body).toEqual({
        locations: [savedByA.body],
      });
      expect((await visitorA.get(`/api/locations/${savedByA.body.id}`).expect(200)).body).toEqual(
        savedByA.body,
      );
      expect((await visitorB.get('/api/locations').expect(200)).body).toEqual({
        locations: [savedByB.body],
      });
    });

    it('assigns ownership on the server and ignores client-supplied ownership fields', async () => {
      const visitorA = request.agent(app);
      const visitorB = request.agent(app);
      await visitorA.get('/api/locations').expect(200);

      const spoofed = await visitorB
        .post('/api/locations?visitorId=1&visitor_id=1&id=999')
        .send({
          ...BISHAN,
          id: 999,
          visitorId: 1,
          visitor_id: 1,
          owner: 1,
        })
        .expect(201);

      expect(spoofed.body.id).not.toBe(999);
      expect(spoofed.body).not.toHaveProperty('visitorId');
      expect(spoofed.body).not.toHaveProperty('visitor_id');
      expect(JSON.stringify(spoofed.body)).not.toContain('visitor');

      expect((await visitorA.get('/api/locations').expect(200)).body).toEqual({ locations: [] });
      expect((await visitorB.get('/api/locations').expect(200)).body).toEqual({
        locations: [spoofed.body],
      });
      expect(await readLocationOwnership()).toEqual([
        {
          id: spoofed.body.id,
          visitorId: 2,
          latitude: BISHAN.latitude,
          longitude: BISHAN.longitude,
        },
      ]);
    });

    it('starts with an empty list when cookies are cleared or a new client connects', async () => {
      const visitorA = request.agent(app);
      const saved = await visitorA.post('/api/locations').send(BISHAN).expect(201);

      const newClient = request.agent(app);
      expect((await newClient.get('/api/locations').expect(200)).body).toEqual({ locations: [] });

      const noCookies = await request(app).get('/api/locations').expect(200);
      expect(noCookies.body).toEqual({ locations: [] });

      expect((await visitorA.get('/api/locations').expect(200)).body).toEqual({
        locations: [saved.body],
      });
    });

    it('hides legacy unowned locations from every visitor operation', async () => {
      const legacyId = await insertLegacyLocation(BISHAN.latitude, BISHAN.longitude);
      const visitorA = request.agent(app);

      expect((await visitorA.get('/api/locations').expect(200)).body).toEqual({ locations: [] });
      expect((await visitorA.get(`/api/locations/${legacyId}`).expect(404)).body).toEqual({
        detail: 'Location not found',
      });
      expect((await visitorA.post(`/api/locations/${legacyId}/refresh`).expect(404)).body).toEqual({
        detail: 'Location not found',
      });
      expect((await visitorA.delete(`/api/locations/${legacyId}`).expect(404)).body).toEqual({
        detail: 'Location not found',
      });
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();

      const created = await visitorA.post('/api/locations').send(BISHAN).expect(201);
      expect(created.body.id).not.toBe(legacyId);
      expect(await readLocationOwnership()).toEqual([
        {
          id: legacyId,
          visitorId: null,
          latitude: BISHAN.latitude,
          longitude: BISHAN.longitude,
        },
        {
          id: created.body.id,
          visitorId: 1,
          latitude: BISHAN.latitude,
          longitude: BISHAN.longitude,
        },
      ]);
    });
  });
});

function getSessionCookie(response: request.Response): string {
  const header = response.headers['set-cookie'] as string | string[] | undefined;
  const cookies = Array.isArray(header) ? header : header ? [header] : [];
  if (cookies.length !== 1 || cookies[0] === undefined) {
    throw new Error(`Expected exactly one Set-Cookie header, received ${cookies.length}`);
  }
  return cookies[0].split(';')[0] ?? '';
}
