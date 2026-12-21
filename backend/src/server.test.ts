import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WeatherClient } from './routes/locations.js';

describe('server API', () => {
  let tempDir: string;
  let app: Awaited<ReturnType<typeof import('./server.js').createApp>>;
  let logger: typeof import('./logger.js').logger;
  const weatherClient = {
    getForecastAreas: vi.fn<WeatherClient['getForecastAreas']>(),
    getCurrentWeather: vi.fn<WeatherClient['getCurrentWeather']>(),
  };

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-server-test-'));
    vi.stubEnv('DATABASE_PATH', join(tempDir, 'weather.db'));
    vi.stubEnv('LOG_LEVEL', 'silent');

    const { createApp } = await import('./server.js');
    ({ logger } = await import('./logger.js'));
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    app = await createApp({
      serveFrontend: false,
      enableRequestLogging: false,
      weatherClient,
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    const { closeDatabase } = await import('./db.js');
    await closeDatabase();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(tempDir, { recursive: true, force: true });
  });

  describe('GET /health', () => {
    it('reports health without calling the weather provider', async () => {
      const response = await request(app).get('/health').expect(200);

      expect(response.body).toEqual({ status: 'healthy' });
      expect(weatherClient.getForecastAreas).not.toHaveBeenCalled();
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/logs', () => {
    it('records frontend event metadata and page and returns an empty 204 response', async () => {
      const payload = {
        event: 'location.refresh',
        metadata: { locationId: 1, success: true },
        page: '/locations',
      };

      const response = await request(app).post('/api/logs').send(payload).expect(204);

      expect(response.text).toBe('');
      expect(logger.info).toHaveBeenCalledExactlyOnceWith(
        { source: 'frontend', ...payload },
        'frontend interaction',
      );
      expect(weatherClient.getForecastAreas).not.toHaveBeenCalled();
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect((await request(app).get('/api/locations').expect(200)).body).toEqual({
        locations: [],
      });
    });

    it.each(['ab', 'a'.repeat(64), 'location_1.refresh:done-ok'])(
      'accepts a valid event name: %s',
      async (event) => {
        await request(app).post('/api/logs').send({ event }).expect(204);

        expect(logger.info).toHaveBeenCalledExactlyOnceWith(
          { source: 'frontend', event, metadata: undefined, page: undefined },
          'frontend interaction',
        );
      },
    );

    it.each([
      {},
      { event: null },
      { event: 123 },
      { event: [] },
      { event: {} },
      { event: '' },
      { event: 'a' },
      { event: 'a'.repeat(65) },
      { event: 'Location.refresh' },
      { event: '1location' },
      { event: 'location refresh' },
      { event: 'location/refresh' },
      { event: 'location\nrefresh' },
    ])('rejects missing or invalid event names: %j', async (body) => {
      const response = await request(app).post('/api/logs').send(body).expect(422);

      expect(response.body).toEqual({ detail: 'event is required' });
      expect(logger.info).not.toHaveBeenCalled();
    });

    it('keeps body-parser errors on non-location routes unchanged and cookie-free', async () => {
      const response = await request(app)
        .post('/api/logs')
        .set('Origin', 'http://evil.example')
        .set('Content-Type', 'application/json')
        .send('{"event":')
        .expect(500);

      expect(response.body).toEqual({ detail: 'Internal server error' });
      expect(response.headers['cache-control']).toBeUndefined();
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(logger.info).not.toHaveBeenCalled();
    });

    it('rejects a missing request body', async () => {
      const response = await request(app).post('/api/logs').expect(422);

      expect(response.body).toEqual({ detail: 'event is required' });
      expect(logger.info).not.toHaveBeenCalled();
    });

    it.each([
      { metadata: 'not an object', page: 123 },
      { metadata: 42, page: {} },
      { metadata: false, page: false },
      { metadata: null, page: null },
    ])('ignores unsupported optional fields: %j', async (fields) => {
      await request(app)
        .post('/api/logs')
        .send({ event: 'location.refresh', ...fields })
        .expect(204);

      expect(logger.info).toHaveBeenCalledExactlyOnceWith(
        {
          source: 'frontend',
          event: 'location.refresh',
          metadata: undefined,
          page: undefined,
        },
        'frontend interaction',
      );
    });
  });
});
