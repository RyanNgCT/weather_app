import 'dotenv/config';
import express from 'express';
import pinoHttpModule from 'pino-http';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { closeDatabase } from './db.js';
import { createLocationsRouter, type WeatherClient } from './routes/locations.js';
import { CROSS_ORIGIN_REJECTION_DETAIL, isSameOriginRequest } from './sameOrigin.js';
import { logger } from './logger.js';
import { registerGracefulShutdown } from './shutdown.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pinoHttp = pinoHttpModule.default ?? pinoHttpModule;
const FRONTEND_EVENT_PATTERN = /^[a-z][a-z0-9_.:-]{1,63}$/;
const LISTEN_HOST = '0.0.0.0';
const DEFAULT_FRONTEND_DIST_PATH = resolve(__dirname, '..', '..', 'frontend', 'dist');
const DEFAULT_DOCS_DIST_PATH = resolve(__dirname, '..', '..', 'docs', 'dist');
const DOCS_NOT_FOUND_FALLBACK = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Page not found | Weather Starter docs</title>
</head>
<body>
<main>
<h1>Page not found</h1>
<p>The documentation page you requested could not be found.</p>
<p><a href="/docs/">Go to the documentation home</a> or <a href="/">return to the app</a>.</p>
</main>
</body>
</html>
`;

interface AppOptions {
  serveFrontend?: boolean;
  enableRequestLogging?: boolean;
  weatherClient?: WeatherClient;
  frontendDistPath?: string;
  docsDistPath?: string;
}

export async function createApp(options: AppOptions = {}) {
  const app = express();
  const serveFrontend = options.serveFrontend ?? process.env.NODE_ENV !== 'test';
  const enableRequestLogging = options.enableRequestLogging ?? process.env.NODE_ENV !== 'test';
  const frontendDistPath = resolve(options.frontendDistPath ?? DEFAULT_FRONTEND_DIST_PATH);
  const docsDistPath = resolve(options.docsDistPath ?? DEFAULT_DOCS_DIST_PATH);

  if (enableRequestLogging) {
    app.use(pinoHttp({ logger }));
  }

  // Location APIs must be guarded before body parsing so malformed or oversized
  // JSON cannot bypass cache-control headers or cross-origin mutation checks.
  app.use('/api/locations', (request, response, next) => {
    response.setHeader('Cache-Control', 'private, no-store');
    if (!isSameOriginRequest(request)) {
      response.status(403).json({ detail: CROSS_ORIGIN_REJECTION_DETAIL });
      return;
    }
    next();
  });

  app.use(express.json());

  app.get('/health', (_request, response) => {
    response.json({ status: 'healthy' });
  });

  app.post('/api/logs', (request, response) => {
    const event = request.body?.event;
    const metadata = request.body?.metadata;
    if (typeof event !== 'string' || !FRONTEND_EVENT_PATTERN.test(event)) {
      response.status(422).json({ detail: 'event is required' });
      return;
    }
    logger.info(
      {
        source: 'frontend',
        event,
        metadata: metadata && typeof metadata === 'object' ? metadata : undefined,
        page: typeof request.body?.page === 'string' ? request.body.page : undefined,
      },
      'frontend interaction',
    );
    response.status(204).end();
  });

  app.use('/api', createLocationsRouter({ weatherClient: options.weatherClient }));

  app.get(/^\/docs$/, (request, response) => {
    const queryIndex = request.originalUrl.indexOf('?');
    const query = queryIndex === -1 ? '' : request.originalUrl.slice(queryIndex);
    response.redirect(301, `/docs/${query}`);
  });

  app.use('/docs', express.static(docsDistPath));

  let docsNotFoundPagePromise: Promise<string> | undefined;

  app.use('/docs', async (_request, response) => {
    docsNotFoundPagePromise ??= readFile(resolve(docsDistPath, '404.html'), 'utf8').catch(
      () => DOCS_NOT_FOUND_FALLBACK,
    );
    response
      .status(404)
      .type('html')
      .send(await docsNotFoundPagePromise);
  });

  if (serveFrontend) {
    if (process.env.NODE_ENV === 'production') {
      app.use(express.static(frontendDistPath));
      app.get('*', (_request, response) => {
        response.sendFile(resolve(frontendDistPath, 'index.html'));
      });
    } else {
      const { createServer } = await import('vite');
      const vite = await createServer({
        root: resolve(__dirname, '..', '..', 'frontend'),
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    }
  }

  app.use(
    (
      error: unknown,
      _request: express.Request,
      response: express.Response,
      _next: express.NextFunction,
    ) => {
      logger.error({ err: error }, 'request failed');
      response.status(500).json({ detail: 'Internal server error' });
    },
  );

  return app;
}

async function startServer(): Promise<void> {
  const port = Number(process.env.PORT ?? 3000);
  const app = await createApp();
  const server = app.listen(port, LISTEN_HOST, () => {
    logger.info({ host: LISTEN_HOST, port }, 'Weather Starter listening');
  });

  registerGracefulShutdown({
    server,
    closeDatabase,
    logger,
    exit: (code) => process.exit(code),
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startServer();
}
