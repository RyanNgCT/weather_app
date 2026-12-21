import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WeatherClient } from './routes/locations.js';

const REACT_DASHBOARD_MARKER = 'react-dashboard-fixture';
const DOCS_NOT_FOUND_MARKER = 'docs-not-found-fixture';

describe('server documentation routing', () => {
  let tempDir: string;
  let createApp: typeof import('./server.js').createApp;
  let app: Awaited<ReturnType<typeof import('./server.js').createApp>>;
  let fallbackApp: Awaited<ReturnType<typeof import('./server.js').createApp>>;
  let docsWithout404App: Awaited<ReturnType<typeof import('./server.js').createApp>>;
  const weatherClient = {
    getForecastAreas: vi.fn<WeatherClient['getForecastAreas']>(),
    getCurrentWeather: vi.fn<WeatherClient['getCurrentWeather']>(),
  };

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-docs-routing-test-'));
    vi.stubEnv('DATABASE_PATH', join(tempDir, 'weather.db'));
    vi.stubEnv('LOG_LEVEL', 'silent');

    const docsDir = join(tempDir, 'docs-dist');
    const frontendDir = join(tempDir, 'frontend-dist');
    await mkdir(join(docsDir, '_astro'), { recursive: true });
    await mkdir(join(docsDir, 'reference', 'api'), { recursive: true });
    await mkdir(join(frontendDir, 'assets'), { recursive: true });
    await writeFile(
      join(docsDir, 'index.html'),
      '<!DOCTYPE html><html><body>docs-home-fixture</body></html>',
    );
    await writeFile(
      join(docsDir, '404.html'),
      `<!DOCTYPE html><html><body><h1>${DOCS_NOT_FOUND_MARKER}</h1><a href="/docs/">Docs</a></body></html>`,
    );
    await writeFile(
      join(docsDir, 'reference', 'api', 'index.html'),
      '<!DOCTYPE html><html><body>docs-api-page-fixture</body></html>',
    );
    await writeFile(join(docsDir, '_astro', 'site.css'), 'body { color: red; }');
    await writeFile(
      join(frontendDir, 'index.html'),
      `<!DOCTYPE html><html><body><div id="root">${REACT_DASHBOARD_MARKER}</div></body></html>`,
    );
    await writeFile(join(frontendDir, 'assets', 'app.js'), 'window.__reactAssetFixture = true;');
    const docsWithout404Dir = join(tempDir, 'docs-without-404');
    await mkdir(docsWithout404Dir, { recursive: true });
    await writeFile(
      join(docsWithout404Dir, 'index.html'),
      '<!DOCTYPE html><html><body>docs-without-404-home-fixture</body></html>',
    );
    await writeFile(
      join(tempDir, 'package.json'),
      JSON.stringify({ name: 'weather-starter', canary: 'docs-traversal-canary' }),
    );

    ({ createApp } = await import('./server.js'));
    const options = {
      serveFrontend: true,
      enableRequestLogging: false,
      weatherClient,
      frontendDistPath: frontendDir,
    };

    vi.stubEnv('NODE_ENV', 'production');
    app = await createApp({ ...options, docsDistPath: docsDir });
    fallbackApp = await createApp({
      ...options,
      docsDistPath: join(tempDir, 'missing-docs-dist'),
    });
    docsWithout404App = await createApp({
      ...options,
      docsDistPath: docsWithout404Dir,
    });
    vi.stubEnv('NODE_ENV', 'test');
  });

  afterAll(async () => {
    const { closeDatabase } = await import('./db.js');
    await closeDatabase();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('redirects /docs to /docs/ with 301 and preserves the query string', async () => {
    const plain = await request(app).get('/docs').expect(301);
    expect(plain.headers.location).toBe('/docs/');
    expect(plain.headers['set-cookie']).toBeUndefined();

    const withQuery = await request(app).get('/docs?from=header&tab=api').expect(301);
    expect(withQuery.headers.location).toBe('/docs/?from=header&tab=api');
    expect(withQuery.headers['set-cookie']).toBeUndefined();
  });

  it('serves the documentation index at /docs/', async () => {
    const response = await request(app).get('/docs/').expect(200);

    expect(response.headers['content-type']).toContain('text/html');
    expect(response.text).toContain('docs-home-fixture');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('serves nested documentation pages and directory redirects', async () => {
    const page = await request(app).get('/docs/reference/api/').expect(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.text).toContain('docs-api-page-fixture');
    expect(page.headers['set-cookie']).toBeUndefined();

    const redirect = await request(app).get('/docs/reference/api?x=1').expect(301);
    expect(redirect.headers.location).toBe('/docs/reference/api/?x=1');
    expect(redirect.headers['set-cookie']).toBeUndefined();
  });

  it('serves documentation assets below /docs/', async () => {
    const response = await request(app).get('/docs/_astro/site.css').expect(200);

    expect(response.headers['content-type']).toContain('text/css');
    expect(response.text).toContain('color: red');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it.each(['/docs/missing/', '/docs/missing/nested/page', '/docs/missing-asset.js'])(
    'returns the documentation 404 page for unknown docs URL %s instead of the React dashboard',
    async (url) => {
      const response = await request(app).get(url).expect(404);

      expect(response.headers['content-type']).toContain('text/html');
      expect(response.text).toContain(DOCS_NOT_FOUND_MARKER);
      expect(response.text).not.toContain(REACT_DASHBOARD_MARKER);
      expect(response.headers['set-cookie']).toBeUndefined();
    },
  );

  it('falls back to a safe docs 404 page with links when the built docs page is unavailable', async () => {
    const missingPage = await request(fallbackApp).get('/docs/unknown/page').expect(404);
    expect(missingPage.headers['content-type']).toContain('text/html');
    expect(missingPage.text).toContain('href="/docs/"');
    expect(missingPage.text).toContain('href="/"');
    expect(missingPage.text).not.toContain(REACT_DASHBOARD_MARKER);
    expect(missingPage.headers['set-cookie']).toBeUndefined();

    const missingDocsRoot = await request(fallbackApp).get('/docs/').expect(404);
    expect(missingDocsRoot.text).toContain('href="/docs/"');
    expect(missingDocsRoot.text).toContain('href="/"');
    expect(missingDocsRoot.text).not.toContain(REACT_DASHBOARD_MARKER);
  });

  it('falls back to the docs 404 page when the docs directory exists without 404.html', async () => {
    const home = await request(docsWithout404App).get('/docs/').expect(200);
    expect(home.text).toContain('docs-without-404-home-fixture');

    const response = await request(docsWithout404App).get('/docs/unknown/page').expect(404);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.text).toContain('href="/docs/"');
    expect(response.text).toContain('href="/"');
    expect(response.text).not.toContain(REACT_DASHBOARD_MARKER);
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it.each([
    '/docs/%2e%2e/package.json',
    '/docs/%2e%2e/%2e%2e/package.json',
    '/docs/..%2f..%2fpackage.json',
    '/docs/reference/%2e%2e/%2e%2e/%2e%2e/package.json',
    '/docs/..%5c..%5cpackage.json',
    '/docs/%E0%A4%A',
    '/docs/%ZZ',
  ])(
    'returns the documentation 404 page for traversal path %s without leaking files',
    async (url) => {
      const response = await request(app).get(url).expect(404);

      expect(response.headers['content-type']).toContain('text/html');
      expect(response.text).toContain(DOCS_NOT_FOUND_MARKER);
      expect(response.text).not.toContain(REACT_DASHBOARD_MARKER);
      expect(response.text).not.toContain('docs-traversal-canary');
      expect(response.text).not.toContain('"weather-starter"');
      expect(response.headers['set-cookie']).toBeUndefined();
    },
  );

  it('caches the resolved docs 404 page per app instance', async () => {
    const fixtureDir = join(tempDir, 'cached-docs-404');
    await mkdir(fixtureDir, { recursive: true });
    const notFoundPath = join(fixtureDir, '404.html');
    await writeFile(notFoundPath, '<!DOCTYPE html><html><body>docs-404-v1</body></html>');
    const docsOptions = {
      serveFrontend: false,
      enableRequestLogging: false,
      weatherClient,
      docsDistPath: fixtureDir,
    };
    const firstApp = await createApp(docsOptions);

    const first = await request(firstApp).get('/docs/missing').expect(404);
    expect(first.text).toContain('docs-404-v1');

    await writeFile(notFoundPath, '<!DOCTYPE html><html><body>docs-404-v2</body></html>');
    const cached = await request(firstApp).get('/docs/missing-again').expect(404);
    expect(cached.text).toContain('docs-404-v1');
    expect(cached.text).not.toContain('docs-404-v2');

    const newApp = await createApp(docsOptions);
    const fresh = await request(newApp).get('/docs/missing').expect(404);
    expect(fresh.text).toContain('docs-404-v2');
  });

  it('caches the fallback docs 404 page when 404.html is missing until a new app is created', async () => {
    const fixtureDir = join(tempDir, 'fallback-cache-docs');
    await mkdir(fixtureDir, { recursive: true });
    const docsOptions = {
      serveFrontend: false,
      enableRequestLogging: false,
      weatherClient,
      docsDistPath: fixtureDir,
    };
    const appWithout404 = await createApp(docsOptions);

    const first = await request(appWithout404).get('/docs/missing').expect(404);
    expect(first.text).toContain('href="/docs/"');
    expect(first.text).toContain('href="/"');

    await writeFile(
      join(fixtureDir, '404.html'),
      '<!DOCTYPE html><html><body>docs-404-added-later</body></html>',
    );
    const cached = await request(appWithout404).get('/docs/missing-again').expect(404);
    expect(cached.text).toContain('href="/docs/"');
    expect(cached.text).not.toContain('docs-404-added-later');

    const newApp = await createApp(docsOptions);
    const fresh = await request(newApp).get('/docs/missing').expect(404);
    expect(fresh.text).toContain('docs-404-added-later');
  });

  it('serves React static assets and the SPA fallback after documentation routes', async () => {
    const root = await request(app).get('/').expect(200);
    expect(root.text).toContain(REACT_DASHBOARD_MARKER);
    expect(root.headers['set-cookie']).toBeUndefined();

    const spaRoute = await request(app).get('/locations/42').expect(200);
    expect(spaRoute.headers['content-type']).toContain('text/html');
    expect(spaRoute.text).toContain(REACT_DASHBOARD_MARKER);

    const asset = await request(app).get('/assets/app.js').expect(200);
    expect(asset.headers['content-type']).toContain('javascript');
    expect(asset.text).toContain('__reactAssetFixture');
  });

  it('keeps /health and shared API routes cookie-free while location APIs set the session cookie', async () => {
    const health = await request(app).get('/health').expect(200);
    expect(health.body).toEqual({ status: 'healthy' });
    expect(health.headers['set-cookie']).toBeUndefined();

    weatherClient.getForecastAreas.mockResolvedValueOnce([]);
    const forecastAreas = await request(app).get('/api/forecast-areas').expect(200);
    expect(forecastAreas.body).toEqual({ areas: [] });
    expect(forecastAreas.headers['set-cookie']).toBeUndefined();

    const locations = await request(app).get('/api/locations').expect(200);
    expect(locations.body).toEqual({ locations: [] });
    expect(locations.headers['cache-control']).toBe('private, no-store');
    expect(locations.headers['set-cookie']).toEqual([
      expect.stringMatching(/^__Host-weather-visitor=[A-Za-z0-9_-]{43}; /),
    ]);
  });
});
