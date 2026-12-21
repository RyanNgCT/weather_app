import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalAdapter } from './dbAdapter.js';
import type { WeatherClient } from './routes/locations.js';
import { isSameOriginRequest } from './sameOrigin.js';
import type { WeatherSnapshot } from './weather.js';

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

const SESSION_MAX_AGE = 90 * 24 * 60 * 60;
const DEV_ATTRIBUTES = [`Max-Age=${SESSION_MAX_AGE}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
const PRODUCTION_ATTRIBUTES = [
  `Max-Age=${SESSION_MAX_AGE}`,
  'Path=/',
  'HttpOnly',
  'Secure',
  'SameSite=Lax',
];

interface VisitorRow {
  id: number;
  tokenHash: string;
  createdAt: string;
  lastUsedAt: string;
}

describe('anonymous browser sessions', () => {
  let tempDir: string;
  let databasePath: string;
  let app: Awaited<ReturnType<typeof import('./server.js').createApp>>;
  let db: typeof import('./db.js');
  let visitors: typeof import('./visitors.js');
  const weatherClient = {
    getForecastAreas: vi.fn<WeatherClient['getForecastAreas']>(),
    getCurrentWeather: vi.fn<WeatherClient['getCurrentWeather']>(),
  };

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-visitors-test-'));
    databasePath = join(tempDir, 'weather.db');
    vi.stubEnv('DATABASE_PATH', databasePath);
    vi.stubEnv('LOG_LEVEL', 'silent');

    const docsDir = join(tempDir, 'docs-dist');
    await mkdir(docsDir, { recursive: true });
    await writeFile(join(docsDir, 'index.html'), '<!DOCTYPE html><html><body>docs</body></html>');

    const { createApp } = await import('./server.js');
    db = await import('./db.js');
    visitors = await import('./visitors.js');
    app = await createApp({
      serveFrontend: false,
      enableRequestLogging: false,
      weatherClient,
      docsDistPath: docsDir,
    });
  });

  beforeEach(async () => {
    await db.resetStore();
    visitors.resetVisitorPruneThrottle();
    weatherClient.getForecastAreas
      .mockReset()
      .mockResolvedValue([{ name: 'Bishan', latitude: 1.35, longitude: 103.85 }]);
    weatherClient.getCurrentWeather.mockReset().mockResolvedValue(weather);
  });

  afterAll(async () => {
    await db.closeDatabase();
    await rm(tempDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  async function readVisitors(): Promise<VisitorRow[]> {
    const adapter = createLocalAdapter(databasePath);
    try {
      const result = await adapter.query(
        'SELECT id, token_hash, created_at, last_used_at FROM visitors ORDER BY id',
        [],
        'all',
      );
      return result.rows.map((row) => {
        const [id, tokenHash, createdAt, lastUsedAt] = row as [number, string, string, string];
        return { id: Number(id), tokenHash, createdAt, lastUsedAt };
      });
    } finally {
      await adapter.close();
    }
  }

  async function setVisitorLastUsedAt(id: number, timestamp: string): Promise<void> {
    const adapter = createLocalAdapter(databasePath);
    try {
      await adapter.query(
        'UPDATE visitors SET last_used_at = ? WHERE id = ?',
        [timestamp, id],
        'run',
      );
    } finally {
      await adapter.close();
    }
  }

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
      return result.rows.map((row) => {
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

  async function insertOwnedLocation(
    visitorId: number | null,
    latitude: number,
    longitude: number,
  ): Promise<void> {
    const adapter = createLocalAdapter(databasePath);
    try {
      await adapter.query(
        `INSERT INTO locations (visitor_id, latitude, longitude, created_at, forecast_periods, daily_forecast)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [visitorId, latitude, longitude, '2026-01-01T00:00:00', '[]', '[]'],
        'run',
      );
    } finally {
      await adapter.close();
    }
  }

  async function executeSql(sql: string, params: unknown[] = []): Promise<void> {
    const adapter = createLocalAdapter(databasePath);
    try {
      await adapter.query(sql, params, 'run');
    } finally {
      await adapter.close();
    }
  }

  function createWhoAmIApp(options: Parameters<typeof visitors.createSessionMiddleware>[0] = {}) {
    const miniApp = express();
    miniApp.use(visitors.createSessionMiddleware(options));
    miniApp.get('/whoami', (request_, response) => {
      response.json({ visitorId: visitors.getVisitorId(request_) });
    });
    return miniApp;
  }

  describe('cookie and token helpers', () => {
    it('uses a __Host- production cookie with Secure, HttpOnly, SameSite=Lax, Path=/, Max-Age and no Domain', () => {
      expect(visitors.getSessionCookieName(true)).toBe('__Host-weather-visitor');
      const options = visitors.getSessionCookieOptions(true);
      expect(options).toEqual({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        maxAge: SESSION_MAX_AGE,
      });
      expect('domain' in options).toBe(false);

      const serialized = visitors.serializeSessionCookie('a'.repeat(43), true);
      expect(serialized.startsWith(`__Host-weather-visitor=${'a'.repeat(43)}; `)).toBe(true);
      expect(serialized.split('; ').slice(1)).toEqual(PRODUCTION_ATTRIBUTES);
      expect(serialized).not.toContain('Domain=');
    });

    it('uses a distinct non-Secure development cookie on HTTP localhost', () => {
      expect(visitors.getSessionCookieName(false)).toBe('weather-visitor');
      const options = visitors.getSessionCookieOptions(false);
      expect(options).toEqual({
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/',
        maxAge: SESSION_MAX_AGE,
      });
      expect('domain' in options).toBe(false);

      const serialized = visitors.serializeSessionCookie('a'.repeat(43), false);
      expect(serialized.startsWith(`weather-visitor=${'a'.repeat(43)}; `)).toBe(true);
      expect(serialized.split('; ').slice(1)).toEqual(DEV_ATTRIBUTES);
      expect(serialized).not.toContain('Secure');
      expect(serialized).not.toContain('Domain=');
    });

    it('generates random 32-byte base64url tokens and strictly validates their format', () => {
      const first = visitors.generateSessionToken();
      const second = visitors.generateSessionToken();
      expect(first).toHaveLength(43);
      expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(second).not.toBe(first);
      expect(visitors.isValidSessionToken(first)).toBe(true);

      for (const invalid of [
        '',
        'a'.repeat(42),
        'a'.repeat(44),
        `${'a'.repeat(42)}=`,
        'not a valid token',
        `${'a'.repeat(42)}B`,
        `${'a'.repeat(42)}!`,
        null,
        undefined,
        123,
      ]) {
        expect(visitors.isValidSessionToken(invalid)).toBe(false);
      }
    });

    it('hashes tokens with SHA-256 as lowercase hex', () => {
      const token = visitors.generateSessionToken();
      const hash = visitors.hashSessionToken(token);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(hash).not.toBe(token);
      expect(hash).toBe(createHash('sha256').update(token, 'utf8').digest('hex'));
    });

    it('accepts only the active cookie name and rejects malformed or missing values', () => {
      const valid = visitors.generateSessionToken();
      expect(visitors.readSessionToken(`other=1; weather-visitor=${valid}`, false)).toBe(valid);
      expect(visitors.readSessionToken(`weather-visitor=${valid}`, true)).toBeNull();
      expect(visitors.readSessionToken(`__Host-weather-visitor=${valid}`, true)).toBe(valid);
      expect(visitors.readSessionToken(`weather-visitor=malformed`, false)).toBeNull();
      expect(visitors.readSessionToken(undefined, false)).toBeNull();
    });
  });

  describe('same-origin checks', () => {
    it('accepts same-origin and non-browser mutation requests', () => {
      expect(
        isSameOriginRequest({
          method: 'POST',
          protocol: 'http',
          headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
        }),
      ).toBe(true);
      expect(
        isSameOriginRequest({
          method: 'DELETE',
          protocol: 'http',
          headers: { host: 'localhost:3000' },
        }),
      ).toBe(true);
      expect(
        isSameOriginRequest({
          method: 'POST',
          protocol: 'http',
          headers: {
            host: 'weather.example.com',
            origin: 'https://weather.example.com',
            'sec-fetch-site': 'same-origin',
            'x-forwarded-proto': 'https, http',
          },
        }),
      ).toBe(true);
    });

    it('rejects cross-origin, cross-site, malformed, and mismatched-scheme requests', () => {
      for (const headers of [
        { host: 'localhost:3000', origin: 'http://evil.example' },
        { host: 'localhost:3000', origin: 'http://localhost:3001' },
        { host: 'localhost:3000', origin: 'null' },
        { host: 'localhost:3000', origin: 'not-an-origin' },
        { host: 'localhost:3000', 'sec-fetch-site': 'cross-site' },
        { host: 'localhost:3000', 'sec-fetch-site': 'same-site' },
        {
          host: 'weather.example.com',
          origin: 'http://weather.example.com',
          'x-forwarded-proto': 'https',
        },
        {
          host: 'weather.example.com',
          origin: 'https://weather.example.com',
          'sec-fetch-site': 'cross-site',
        },
      ]) {
        expect(isSameOriginRequest({ method: 'POST', protocol: 'http', headers })).toBe(false);
      }
      expect(
        isSameOriginRequest({
          method: 'POST',
          protocol: 'http',
          headers: { host: 'localhost:3000', 'sec-fetch-site': 'cross-site' },
        }),
      ).toBe(false);
    });

    it('ignores non-mutating methods', () => {
      expect(
        isSameOriginRequest({
          method: 'GET',
          protocol: 'http',
          headers: { host: 'localhost:3000', origin: 'http://evil.example' },
        }),
      ).toBe(true);
    });
  });

  describe('session middleware', () => {
    it('attaches the visitor id and refreshes last-used time, expiring after 90 days of inactivity', async () => {
      let clock = new Date('2026-01-01T00:00:00.000Z');
      const miniApp = createWhoAmIApp({ isProduction: false, now: () => clock });
      const agent = request.agent(miniApp);

      const first = await agent.get('/whoami').expect(200);
      expect(first.body).toEqual({ visitorId: 1 });
      const token1 = parseCookieValue(
        getSessionSetCookie(first),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      const afterFirst = await readVisitors();
      expect(afterFirst).toEqual([
        {
          id: 1,
          tokenHash: createHash('sha256').update(token1).digest('hex'),
          createdAt: '2026-01-01T00:00:00.000Z',
          lastUsedAt: '2026-01-01T00:00:00.000Z',
        },
      ]);

      clock = new Date('2026-01-11T00:00:00.000Z');
      const second = await agent.get('/whoami').expect(200);
      expect(second.body).toEqual({ visitorId: 1 });
      expect(parseCookieValue(getSessionSetCookie(second), 'weather-visitor', DEV_ATTRIBUTES)).toBe(
        token1,
      );
      expect((await readVisitors())[0]?.lastUsedAt).toBe('2026-01-11T00:00:00.000Z');

      // Exactly 90 days after the refreshed last use, the session has expired.
      // The opportunistic cleanup also prunes the expired visitor row.
      clock = new Date('2026-04-11T00:00:00.000Z');
      const expired = await agent.get('/whoami').expect(200);
      expect(expired.body).toEqual({ visitorId: 2 });
      const token2 = parseCookieValue(
        getSessionSetCookie(expired),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      expect(token2).not.toBe(token1);

      let rows = await readVisitors();
      expect(rows).toEqual([
        {
          id: 2,
          tokenHash: createHash('sha256').update(token2).digest('hex'),
          createdAt: '2026-04-11T00:00:00.000Z',
          lastUsedAt: '2026-04-11T00:00:00.000Z',
        },
      ]);

      const replay = await request(miniApp)
        .get('/whoami')
        .set('Cookie', `weather-visitor=${token1}`)
        .expect(200);
      expect(replay.body).toEqual({ visitorId: 3 });
      const token3 = parseCookieValue(
        getSessionSetCookie(replay),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      expect(token3).not.toBe(token1);
      rows = await readVisitors();
      expect(rows.map((row) => row.id)).toEqual([2, 3]);
      expect(rows[1]?.tokenHash).toBe(createHash('sha256').update(token3).digest('hex'));
    });

    it('uses the production cookie name and attributes when configured for production', async () => {
      const miniApp = createWhoAmIApp({ isProduction: true });

      const response = await request(miniApp).get('/whoami').expect(200);
      expect(response.body).toEqual({ visitorId: 1 });
      const token = parseCookieValue(
        getSessionSetCookie(response),
        '__Host-weather-visitor',
        PRODUCTION_ATTRIBUTES,
      );
      expect(visitors.isValidSessionToken(token)).toBe(true);
      const rows = await readVisitors();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    });
  });

  describe('expired visitor cleanup', () => {
    it('prunes expired visitors with their owned locations while preserving active and legacy rows', async () => {
      const expired = await db.createVisitor('expired-hash', '2026-01-01T00:00:00.000Z');
      const atCutoff = await db.createVisitor('cutoff-hash', '2026-04-01T00:00:00.000Z');
      const active = await db.createVisitor('active-hash', '2026-04-01T00:00:00.001Z');
      await insertOwnedLocation(expired.id, 1.35, 103.85);
      await insertOwnedLocation(expired.id, 1.4, 103.9);
      await insertOwnedLocation(atCutoff.id, 1.36, 103.86);
      await insertOwnedLocation(active.id, 1.3, 103.8);
      await insertOwnedLocation(null, 1.2, 103.7);

      await db.pruneExpiredVisitors(new Date('2026-04-01T00:00:00.000Z'));

      expect((await readVisitors()).map((row) => row.id)).toEqual([active.id]);
      expect(await readLocationOwnership()).toEqual([
        { id: 4, visitorId: active.id, latitude: 1.3, longitude: 103.8 },
        { id: 5, visitorId: null, latitude: 1.2, longitude: 103.7 },
      ]);
    });

    it('rolls back both deletes when pruning fails', async () => {
      const expired = await db.createVisitor('expired-hash', '2026-01-01T00:00:00.000Z');
      await insertOwnedLocation(expired.id, 1.35, 103.85);
      await executeSql(
        "CREATE TRIGGER block_visitor_prune BEFORE DELETE ON visitors BEGIN SELECT RAISE(ABORT, 'blocked'); END",
      );
      try {
        await expect(
          db.pruneExpiredVisitors(new Date('2026-04-01T00:00:00.000Z')),
        ).rejects.toThrow();
        expect((await readVisitors()).map((row) => row.id)).toEqual([expired.id]);
        expect(await readLocationOwnership()).toHaveLength(1);
      } finally {
        await executeSql('DROP TRIGGER IF EXISTS block_visitor_prune');
      }
    });

    it('prunes opportunistically at most once per hour on creation and session resolution', async () => {
      let clock = new Date('2026-06-01T00:00:00.000Z');
      const miniApp = createWhoAmIApp({ isProduction: false, now: () => clock });

      const expiredA = await db.createVisitor('expired-a', '2025-12-01T00:00:00.000Z');
      await insertOwnedLocation(expiredA.id, 1.35, 103.85);
      const active = await db.createVisitor('active', '2026-05-20T00:00:00.000Z');
      await insertOwnedLocation(active.id, 1.3, 103.8);
      await insertOwnedLocation(null, 1.2, 103.7);

      const agent = request.agent(miniApp);
      const first = await agent.get('/whoami').expect(200);
      expect(first.body).toEqual({ visitorId: 3 });
      const token = parseCookieValue(getSessionSetCookie(first), 'weather-visitor', DEV_ATTRIBUTES);
      expect((await readVisitors()).map((row) => row.id)).toEqual([active.id, 3]);
      expect((await readLocationOwnership()).map((row) => row.latitude)).toEqual([1.3, 1.2]);

      const expiredB = await db.createVisitor('expired-b', '2025-11-01T00:00:00.000Z');
      await insertOwnedLocation(expiredB.id, 1.4, 103.9);

      clock = new Date('2026-06-01T00:30:00.000Z');
      const throttled = await request(miniApp).get('/whoami').expect(200);
      expect(throttled.body).toEqual({ visitorId: 5 });
      expect((await readVisitors()).map((row) => row.id)).toEqual([2, 3, 4, 5]);
      expect((await readLocationOwnership()).map((row) => row.latitude)).toEqual([1.3, 1.2, 1.4]);

      clock = new Date('2026-06-01T01:01:00.000Z');
      const resolved = await agent.get('/whoami').expect(200);
      expect(resolved.body).toEqual({ visitorId: 3 });
      expect(
        parseCookieValue(getSessionSetCookie(resolved), 'weather-visitor', DEV_ATTRIBUTES),
      ).toBe(token);
      expect((await readVisitors()).map((row) => row.id)).toEqual([2, 3, 5]);
      expect((await readLocationOwnership()).map((row) => row.latitude)).toEqual([1.3, 1.2]);
    });

    it('keeps session creation and resolution working when pruning fails', async () => {
      let clock = new Date('2026-06-01T00:00:00.000Z');
      const miniApp = createWhoAmIApp({ isProduction: false, now: () => clock });
      const expired = await db.createVisitor('expired', '2025-12-01T00:00:00.000Z');
      await insertOwnedLocation(expired.id, 1.35, 103.85);
      await executeSql(
        "CREATE TRIGGER block_visitor_prune BEFORE DELETE ON visitors BEGIN SELECT RAISE(ABORT, 'blocked'); END",
      );
      try {
        const agent = request.agent(miniApp);
        const created = await agent.get('/whoami').expect(200);
        expect(created.body).toEqual({ visitorId: 2 });
        const token = parseCookieValue(
          getSessionSetCookie(created),
          'weather-visitor',
          DEV_ATTRIBUTES,
        );
        expect((await readVisitors()).map((row) => row.id)).toEqual([1, 2]);
        expect(await readLocationOwnership()).toHaveLength(1);

        visitors.resetVisitorPruneThrottle();
        clock = new Date('2026-06-01T00:10:00.000Z');
        const resolved = await agent.get('/whoami').expect(200);
        expect(resolved.body).toEqual({ visitorId: 2 });
        expect(
          parseCookieValue(getSessionSetCookie(resolved), 'weather-visitor', DEV_ATTRIBUTES),
        ).toBe(token);
        expect((await readVisitors()).map((row) => row.id)).toEqual([1, 2]);
        expect(await readLocationOwnership()).toHaveLength(1);
      } finally {
        await executeSql('DROP TRIGGER IF EXISTS block_visitor_prune');
      }
    });
  });

  describe('location API sessions', () => {
    it('gives a returning browser the same DB-backed visitor and stores only the token hash', async () => {
      const agent = request.agent(app);

      const first = await agent.get('/api/locations').expect(200);
      expect(first.body).toEqual({ locations: [] });
      expect(first.headers['cache-control']).toBe('private, no-store');
      const token = parseCookieValue(getSessionSetCookie(first), 'weather-visitor', DEV_ATTRIBUTES);
      expect(visitors.isValidSessionToken(token)).toBe(true);

      const expectedHash = createHash('sha256').update(token, 'utf8').digest('hex');
      const firstRows = await readVisitors();
      expect(firstRows).toHaveLength(1);
      expect(firstRows[0]?.tokenHash).toBe(expectedHash);
      expect(firstRows[0]?.tokenHash).not.toBe(token);
      expect(JSON.stringify(firstRows)).not.toContain(token);
      expect(Number.isNaN(Date.parse(firstRows[0]?.createdAt ?? ''))).toBe(false);
      expect(Number.isNaN(Date.parse(firstRows[0]?.lastUsedAt ?? ''))).toBe(false);

      const second = await agent.get('/api/locations').expect(200);
      expect(second.headers['cache-control']).toBe('private, no-store');
      expect(parseCookieValue(getSessionSetCookie(second), 'weather-visitor', DEV_ATTRIBUTES)).toBe(
        token,
      );
      const secondRows = await readVisitors();
      expect(secondRows).toHaveLength(1);
      expect(secondRows[0]?.id).toBe(firstRows[0]?.id);
      expect(secondRows[0]?.tokenHash).toBe(expectedHash);
    });

    it('gives a different browser profile a separate visitor', async () => {
      const agentA = request.agent(app);
      const agentB = request.agent(app);

      const tokenA = parseCookieValue(
        getSessionSetCookie(await agentA.get('/api/locations').expect(200)),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      const tokenB = parseCookieValue(
        getSessionSetCookie(await agentB.get('/api/locations').expect(200)),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );

      expect(tokenB).not.toBe(tokenA);
      const rows = await readVisitors();
      expect(rows.map((row) => row.id)).toEqual([1, 2]);
      expect(rows.map((row) => row.tokenHash)).toEqual([
        createHash('sha256').update(tokenA).digest('hex'),
        createHash('sha256').update(tokenB).digest('hex'),
      ]);
    });

    it('starts a new anonymous visitor when cookies are cleared while the old browser keeps its identity', async () => {
      const agent = request.agent(app);
      const token1 = parseCookieValue(
        getSessionSetCookie(await agent.get('/api/locations').expect(200)),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );

      const cleared = await request(app).get('/api/locations').expect(200);
      const token2 = parseCookieValue(
        getSessionSetCookie(cleared),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      expect(token2).not.toBe(token1);
      expect((await readVisitors()).map((row) => row.id)).toEqual([1, 2]);

      const returning = await agent.get('/api/locations').expect(200);
      expect(
        parseCookieValue(getSessionSetCookie(returning), 'weather-visitor', DEV_ATTRIBUTES),
      ).toBe(token1);
      expect((await readVisitors()).map((row) => row.id)).toEqual([1, 2]);
    });

    it.each([
      'weather-visitor=malformed',
      `weather-visitor=${'a'.repeat(42)}`,
      `weather-visitor=${'a'.repeat(44)}`,
      'weather-visitor=bad%20token',
      'weather-visitor=',
      'weather-visitor=1',
      'other=value',
    ])('ignores malformed or unknown cookie %s and creates a fresh visitor', async (cookie) => {
      const response = await request(app).get('/api/locations').set('Cookie', cookie).expect(200);
      const token = parseCookieValue(
        getSessionSetCookie(response),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );

      const rows = await readVisitors();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
      const presentedValue = cookie.slice(cookie.indexOf('=') + 1);
      if (presentedValue) {
        expect(rows[0]?.tokenHash).not.toBe(
          createHash('sha256').update(presentedValue).digest('hex'),
        );
      }
      expect(JSON.stringify(rows)).not.toContain('malformed');
    });

    it('does not accept a production-named cookie in development', async () => {
      const validToken = visitors.generateSessionToken();
      const response = await request(app)
        .get('/api/locations')
        .set('Cookie', `__Host-weather-visitor=${validToken}`)
        .expect(200);

      const newToken = parseCookieValue(
        getSessionSetCookie(response),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      expect(newToken).not.toBe(validToken);
      const rows = await readVisitors();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.tokenHash).toBe(createHash('sha256').update(newToken).digest('hex'));
      expect(rows[0]?.tokenHash).not.toBe(createHash('sha256').update(validToken).digest('hex'));
    });

    it('rejects a tampered token and creates a new visitor without touching the original', async () => {
      const agent = request.agent(app);
      const originalToken = parseCookieValue(
        getSessionSetCookie(await agent.get('/api/locations').expect(200)),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      const originalRows = await readVisitors();
      const replacement = originalToken[0] === 'A' ? 'B' : 'A';
      const tamperedToken = `${replacement}${originalToken.slice(1)}`;
      expect(visitors.isValidSessionToken(tamperedToken)).toBe(true);

      const response = await request(app)
        .get('/api/locations')
        .set('Cookie', `weather-visitor=${tamperedToken}`)
        .expect(200);
      const newToken = parseCookieValue(
        getSessionSetCookie(response),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      expect(newToken).not.toBe(originalToken);
      expect(newToken).not.toBe(tamperedToken);

      const rows = await readVisitors();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual(originalRows[0]);
      expect(rows[1]?.id).not.toBe(rows[0]?.id);
      expect(rows[1]?.tokenHash).toBe(createHash('sha256').update(newToken).digest('hex'));
      expect(rows.map((row) => row.tokenHash)).not.toContain(
        createHash('sha256').update(tamperedToken).digest('hex'),
      );

      const returning = await agent.get('/api/locations').expect(200);
      expect(
        parseCookieValue(getSessionSetCookie(returning), 'weather-visitor', DEV_ATTRIBUTES),
      ).toBe(originalToken);
      expect((await readVisitors()).map((row) => row.id)).toEqual([1, 2]);
    });

    it('replaces an expired cookie with a new visitor and never revives the old identity', async () => {
      const agent = request.agent(app);
      const expiredToken = parseCookieValue(
        getSessionSetCookie(await agent.get('/api/locations').expect(200)),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      const oldTimestamp = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString();
      await setVisitorLastUsedAt(1, oldTimestamp);

      const refreshed = await agent.get('/api/locations').expect(200);
      const newToken = parseCookieValue(
        getSessionSetCookie(refreshed),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      expect(newToken).not.toBe(expiredToken);

      let rows = await readVisitors();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual({
        id: 1,
        tokenHash: createHash('sha256').update(expiredToken).digest('hex'),
        createdAt: expect.any(String),
        lastUsedAt: oldTimestamp,
      });
      expect(rows[1]?.id).toBe(2);
      expect(rows[1]?.tokenHash).toBe(createHash('sha256').update(newToken).digest('hex'));

      const replay = await request(app)
        .get('/api/locations')
        .set('Cookie', `weather-visitor=${expiredToken}`)
        .expect(200);
      const replayToken = parseCookieValue(
        getSessionSetCookie(replay),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      expect(replayToken).not.toBe(expiredToken);
      expect(replayToken).not.toBe(newToken);
      rows = await readVisitors();
      expect(rows).toHaveLength(3);
      expect(rows[0]?.lastUsedAt).toBe(oldTimestamp);
      expect(rows[2]?.tokenHash).toBe(createHash('sha256').update(replayToken).digest('hex'));
    });

    it('persists visitor rows so a reopened local adapter resolves the same visitor', async () => {
      const agent = request.agent(app);
      const token = parseCookieValue(
        getSessionSetCookie(await agent.get('/api/locations').expect(200)),
        'weather-visitor',
        DEV_ATTRIBUTES,
      );
      const expectedHash = createHash('sha256').update(token).digest('hex');

      const firstAdapter = createLocalAdapter(databasePath);
      let firstRow: unknown[];
      try {
        const result = await firstAdapter.query(
          'SELECT id, token_hash FROM visitors WHERE token_hash = ?',
          [expectedHash],
          'get',
        );
        firstRow = result.rows as unknown[];
      } finally {
        await firstAdapter.close();
      }
      expect(firstRow).toEqual([1, expectedHash]);

      const reopenedAdapter = createLocalAdapter(databasePath);
      try {
        const result = await reopenedAdapter.query(
          'SELECT id, token_hash FROM visitors WHERE token_hash = ?',
          [expectedHash],
          'get',
        );
        expect(result.rows).toEqual(firstRow);
      } finally {
        await reopenedAdapter.close();
      }

      const resumed = await request(app)
        .get('/api/locations')
        .set('Cookie', `weather-visitor=${token}`)
        .expect(200);
      expect(
        parseCookieValue(getSessionSetCookie(resumed), 'weather-visitor', DEV_ATTRIBUTES),
      ).toBe(token);
      expect((await readVisitors()).map((row) => row.id)).toEqual([1]);
    });

    it('does not set session cookies on health, logs, forecast areas, or docs routes', async () => {
      const health = await request(app).get('/health').expect(200);
      expect(health.headers['set-cookie']).toBeUndefined();

      const logs = await request(app)
        .post('/api/logs')
        .send({ event: 'session.probe' })
        .expect(204);
      expect(logs.headers['set-cookie']).toBeUndefined();

      const forecastAreas = await request(app).get('/api/forecast-areas').expect(200);
      expect(forecastAreas.body).toEqual({
        areas: [{ name: 'Bishan', latitude: 1.35, longitude: 103.85 }],
      });
      expect(forecastAreas.headers['set-cookie']).toBeUndefined();

      const docs = await request(app).get('/docs/').expect(200);
      expect(docs.headers['set-cookie']).toBeUndefined();
      const missingDocs = await request(app).get('/docs/missing').expect(404);
      expect(missingDocs.headers['set-cookie']).toBeUndefined();

      expect(await readVisitors()).toEqual([]);
    });

    it('rejects cross-origin mutations with malformed or oversized JSON before parsing', async () => {
      const malformed = await request(app)
        .post('/api/locations')
        .set('Host', 'localhost:3000')
        .set('Origin', 'http://evil.example')
        .set('Content-Type', 'application/json')
        .send('{"latitude":')
        .expect(403);
      expect(malformed.body).toEqual({ detail: 'Cross-origin request rejected' });
      expect(malformed.headers['cache-control']).toBe('private, no-store');
      expect(malformed.headers['set-cookie']).toBeUndefined();

      const oversized = await request(app)
        .post('/api/locations')
        .set('Host', 'localhost:3000')
        .set('Origin', 'http://evil.example')
        .set('Content-Type', 'application/json')
        .send(
          JSON.stringify({ latitude: 1.35, longitude: 103.85, padding: 'x'.repeat(120 * 1024) }),
        )
        .expect(403);
      expect(oversized.body).toEqual({ detail: 'Cross-origin request rejected' });
      expect(oversized.headers['cache-control']).toBe('private, no-store');
      expect(oversized.headers['set-cookie']).toBeUndefined();

      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect(await readVisitors()).toEqual([]);
      expect(await db.listLocations()).toEqual([]);
    });

    it('sets Cache-Control on malformed and oversized same-origin JSON bodies without changing error shape', async () => {
      const malformed = await request(app)
        .post('/api/locations')
        .set('Host', 'localhost:3000')
        .set('Origin', 'http://localhost:3000')
        .set('Content-Type', 'application/json')
        .send('{"latitude":')
        .expect(500);
      expect(malformed.body).toEqual({ detail: 'Internal server error' });
      expect(malformed.headers['cache-control']).toBe('private, no-store');
      expect(malformed.headers['set-cookie']).toBeUndefined();

      const oversized = await request(app)
        .post('/api/locations')
        .set('Host', 'localhost:3000')
        .set('Origin', 'http://localhost:3000')
        .set('Content-Type', 'application/json')
        .send(
          JSON.stringify({ latitude: 1.35, longitude: 103.85, padding: 'x'.repeat(120 * 1024) }),
        )
        .expect(500);
      expect(oversized.body).toEqual({ detail: 'Internal server error' });
      expect(oversized.headers['cache-control']).toBe('private, no-store');
      expect(oversized.headers['set-cookie']).toBeUndefined();

      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect(await readVisitors()).toEqual([]);
      expect(await db.listLocations()).toEqual([]);
    });

    it('sets Cache-Control: private, no-store on every location API response including errors', async () => {
      const agent = request.agent(app);
      const empty = await agent.get('/api/locations').expect(200);
      expect(empty.headers['cache-control']).toBe('private, no-store');

      const invalid = await agent.post('/api/locations').send({}).expect(422);
      expect(invalid.headers['cache-control']).toBe('private, no-store');

      const created = await agent
        .post('/api/locations')
        .send({ latitude: 1.35, longitude: 103.85 })
        .expect(201);
      expect(created.headers['cache-control']).toBe('private, no-store');

      const duplicate = await agent
        .post('/api/locations')
        .send({ latitude: 1.35, longitude: 103.85 })
        .expect(409);
      expect(duplicate.headers['cache-control']).toBe('private, no-store');

      const missing = await agent.get('/api/locations/99999').expect(404);
      expect(missing.headers['cache-control']).toBe('private, no-store');

      const missingDelete = await agent.delete('/api/locations/99999').expect(404);
      expect(missingDelete.headers['cache-control']).toBe('private, no-store');

      const missingRefresh = await agent.post('/api/locations/99999/refresh').expect(404);
      expect(missingRefresh.headers['cache-control']).toBe('private, no-store');

      const { WeatherProviderError } = await import('./weather.js');
      weatherClient.getCurrentWeather.mockRejectedValueOnce(
        new WeatherProviderError('Provider unavailable'),
      );
      const failedRefresh = await agent
        .post(`/api/locations/${created.body.id}/refresh`)
        .expect(502);
      expect(failedRefresh.body).toEqual({ detail: 'Provider unavailable' });
      expect(failedRefresh.headers['cache-control']).toBe('private, no-store');
    });

    it('rejects cross-origin mutations before validation, sessions, state changes, or weather calls', async () => {
      const response = await request(app)
        .post('/api/locations')
        .set('Host', 'weather.example.com')
        .set('Origin', 'https://evil.example')
        .send({})
        .expect(403);

      expect(response.body).toEqual({ detail: 'Cross-origin request rejected' });
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect(await readVisitors()).toEqual([]);
      expect(await db.listLocations()).toEqual([]);
    });

    it('protects delete and refresh with same-origin checks before reading or changing state', async () => {
      const agent = request.agent(app);
      const created = await agent
        .post('/api/locations')
        .send({ latitude: 1.35, longitude: 103.85 })
        .expect(201);
      const locationId = created.body.id as number;
      weatherClient.getCurrentWeather.mockClear();

      const crossOriginDelete = await agent
        .delete(`/api/locations/${locationId}`)
        .set('Host', 'localhost:3000')
        .set('Origin', 'http://evil.example')
        .expect(403);
      expect(crossOriginDelete.body).toEqual({ detail: 'Cross-origin request rejected' });
      expect(crossOriginDelete.headers['set-cookie']).toBeUndefined();
      expect(await db.getLocation(locationId)).not.toBeNull();

      const crossOriginRefresh = await request(app)
        .post(`/api/locations/${locationId}/refresh`)
        .set('Host', 'localhost:3000')
        .set('Origin', 'http://evil.example')
        .expect(403);
      expect(crossOriginRefresh.body).toEqual({ detail: 'Cross-origin request rejected' });
      expect(crossOriginRefresh.headers['set-cookie']).toBeUndefined();

      const crossSiteRefresh = await request(app)
        .post(`/api/locations/${locationId}/refresh`)
        .set('Host', 'localhost:3000')
        .set('Sec-Fetch-Site', 'cross-site')
        .expect(403);
      expect(crossSiteRefresh.body).toEqual({ detail: 'Cross-origin request rejected' });

      const sameOriginHttpRefresh = await request(app)
        .post(`/api/locations/${locationId}/refresh`)
        .set('Host', 'localhost:3000')
        .set('Origin', 'http://localhost:3000')
        .set('Sec-Fetch-Site', 'same-origin')
        .expect(200);
      expect(sameOriginHttpRefresh.headers['cache-control']).toBe('private, no-store');
      expect(weatherClient.getCurrentWeather).toHaveBeenCalledTimes(1);

      const proxiedHttpsRefresh = await request(app)
        .post(`/api/locations/${locationId}/refresh`)
        .set('Host', 'weather.example.com')
        .set('X-Forwarded-Proto', 'https, http')
        .set('Origin', 'https://weather.example.com')
        .expect(200);
      expect(proxiedHttpsRefresh.headers['cache-control']).toBe('private, no-store');
      expect(weatherClient.getCurrentWeather).toHaveBeenCalledTimes(2);

      const sameOriginDelete = await request(app)
        .delete(`/api/locations/${locationId}`)
        .set('Host', 'localhost:3000')
        .set('Origin', 'http://localhost:3000')
        .expect(204);
      expect(sameOriginDelete.headers['cache-control']).toBe('private, no-store');
      expect(await db.getLocation(locationId)).toBeNull();
    });

    it.each([
      {
        label: 'mismatched https origin behind proxy',
        headers: {
          Host: 'weather.example.com',
          Origin: 'http://weather.example.com',
          'X-Forwarded-Proto': 'https',
        },
      },
      {
        label: 'lookalike origin suffix',
        headers: {
          Host: 'weather.example.com',
          Origin: 'https://weather.example.com.evil.example',
          'X-Forwarded-Proto': 'https',
        },
      },
      {
        label: 'mismatched port',
        headers: { Host: 'localhost:3000', Origin: 'http://localhost:3001' },
      },
      {
        label: 'cross-site fetch metadata without origin',
        headers: { Host: 'localhost:3000', 'Sec-Fetch-Site': 'cross-site' },
      },
      {
        label: 'same-site fetch metadata without origin',
        headers: { Host: 'localhost:3000', 'Sec-Fetch-Site': 'same-site' },
      },
    ])('rejects cross-origin mutation: $label', async ({ headers }) => {
      const response = await request(app)
        .post('/api/locations')
        .set(headers)
        .send({ latitude: 1.35, longitude: 103.85 })
        .expect(403);

      expect(response.body).toEqual({ detail: 'Cross-origin request rejected' });
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(weatherClient.getCurrentWeather).not.toHaveBeenCalled();
      expect(await readVisitors()).toEqual([]);
      expect(await db.listLocations()).toEqual([]);
    });

    it('accepts same-origin and non-browser mutations', async () => {
      const sameOrigin = await request(app)
        .post('/api/locations')
        .set('Host', 'localhost:3000')
        .set('Origin', 'http://localhost:3000')
        .set('Sec-Fetch-Site', 'same-origin')
        .send({ latitude: 1.35, longitude: 103.85 })
        .expect(201);
      expect(sameOrigin.body).toMatchObject({ latitude: 1.35, longitude: 103.85 });
      expect(sameOrigin.headers['cache-control']).toBe('private, no-store');

      const proxiedHttps = await request(app)
        .post('/api/locations')
        .set('Host', 'weather.example.com')
        .set('X-Forwarded-Proto', 'https')
        .set('Origin', 'https://weather.example.com')
        .send({ latitude: 1.4, longitude: 103.9 })
        .expect(201);
      expect(proxiedHttps.body).toMatchObject({ latitude: 1.4, longitude: 103.9 });

      const nonBrowser = await request(app)
        .post('/api/locations')
        .send({ latitude: 1.3, longitude: 103.8 })
        .expect(201);
      expect(nonBrowser.body).toMatchObject({ latitude: 1.3, longitude: 103.8 });
    });

    it('deletes only with a valid same-origin request and keeps missing locations as 404', async () => {
      const crossOriginMissing = await request(app)
        .delete('/api/locations/99999')
        .set('Origin', 'http://evil.example')
        .expect(403);
      expect(crossOriginMissing.body).toEqual({ detail: 'Cross-origin request rejected' });

      const missing = await request(app).delete('/api/locations/99999').expect(404);
      expect(missing.body).toEqual({ detail: 'Location not found' });
      expect(missing.headers['cache-control']).toBe('private, no-store');
    });
  });
});

function getSessionSetCookie(response: request.Response): string {
  const header = response.headers['set-cookie'] as string | string[] | undefined;
  const cookies = Array.isArray(header) ? header : header ? [header] : [];
  if (cookies.length !== 1) {
    throw new Error(`Expected exactly one Set-Cookie header, received ${cookies.length}`);
  }
  const [cookie] = cookies;
  if (cookie === undefined) {
    throw new Error('Expected a Set-Cookie header');
  }
  return cookie;
}

function parseCookieValue(setCookie: string, name: string, attributes: string[]): string {
  const [pair = '', ...rest] = setCookie.split(';').map((part) => part.trim());
  expect(pair.startsWith(`${name}=`)).toBe(true);
  expect(rest).toEqual(attributes);
  return decodeURIComponent(pair.slice(name.length + 1));
}
