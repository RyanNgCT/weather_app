import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import express from 'express';
import pinoHttpModule from 'pino-http';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultStream, createLogger, resolveLogPath } from './logger.js';

const pinoHttp = pinoHttpModule.default ?? pinoHttpModule;

const SECRET_COOKIE = 'weather-visitor=super-secret-session-token';
const SECRET_AUTHORIZATION = 'Bearer super-secret-authorization-token';
const SECRET_API_KEY = 'super-secret-api-key';
const SECRET_SET_COOKIE = '__Host-weather-visitor=super-secret-session-token; Path=/; HttpOnly';

describe('logger redaction', () => {
  it('redacts cookie, authorization, api-key, and set-cookie headers through createLogger', async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const testLogger = createLogger(stream, { level: 'info' });

    testLogger.info(
      {
        req: {
          headers: {
            host: 'localhost:3000',
            cookie: SECRET_COOKIE,
            authorization: SECRET_AUTHORIZATION,
            'x-api-key': SECRET_API_KEY,
          },
        },
        res: {
          headers: {
            'content-type': 'application/json',
            'set-cookie': SECRET_SET_COOKIE,
          },
        },
      },
      'request completed',
    );

    const output = lines.join('');
    expect(output).not.toContain('super-secret');
    expect(JSON.parse(output)).toMatchObject({
      req: {
        headers: {
          host: 'localhost:3000',
          cookie: '[Redacted]',
          authorization: '[Redacted]',
          'x-api-key': '[Redacted]',
        },
      },
      res: {
        headers: {
          'content-type': 'application/json',
          'set-cookie': '[Redacted]',
        },
      },
    });
  });

  it('redacts headers logged by the pino-http child logger built from createLogger', async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const testLogger = createLogger(stream, { level: 'info' });
    const testApp = express();
    testApp.use(pinoHttp({ logger: testLogger }));
    testApp.get('/probe', (_request, response) => {
      response.append('Set-Cookie', SECRET_SET_COOKIE);
      response.status(204).end();
    });

    await request(testApp)
      .get('/probe')
      .set('Cookie', SECRET_COOKIE)
      .set('Authorization', SECRET_AUTHORIZATION)
      .set('X-API-Key', SECRET_API_KEY)
      .expect(204);
    await new Promise((resolve) => setImmediate(resolve));

    const output = lines.join('');
    expect(output).not.toBe('');
    expect(output).not.toContain('super-secret');
    expect(output).toContain('[Redacted]');
    const parsed = JSON.parse(lines[0] ?? '{}') as {
      req?: { headers?: Record<string, string> };
      res?: { headers?: Record<string, string> };
    };
    expect(parsed.req?.headers?.cookie).toBe('[Redacted]');
    expect(parsed.req?.headers?.authorization).toBe('[Redacted]');
    expect(parsed.req?.headers?.['x-api-key']).toBe('[Redacted]');
    expect(parsed.res?.headers?.['set-cookie']).toBe('[Redacted]');
  });
});

class FakeLogDestination extends EventEmitter {
  chunks: string[] = [];
  ended = false;

  write(chunk: string): void {
    this.chunks.push(chunk);
  }

  end(): void {
    this.ended = true;
  }
}

interface MultiStreamLike {
  write(data: string): void;
  end(): void;
  streams: {
    stream: {
      fd?: number;
      sync?: boolean;
      destroyed?: boolean;
      once?: (event: string, listener: () => void) => void;
    };
  }[];
}

async function closeMultiStream(stream: MultiStreamLike): Promise<void> {
  const fileStream = stream.streams.find((entry) => typeof entry.stream.fd === 'number')?.stream;
  if (!fileStream || fileStream.destroyed || !fileStream.once) {
    stream.end();
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    }
    const timer = setTimeout(finish, 1000);
    timer.unref();
    fileStream.once?.('close', finish);
    stream.end();
  });
}

describe('logger stream configuration', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('resolveLogPath', () => {
    it('uses a trimmed LOG_FILE_PATH override', () => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('LOG_FILE_PATH', '  /tmp/custom.log  ');

      expect(resolveLogPath()).toBe('/tmp/custom.log');
    });

    it('defaults production to the temp directory when LOG_FILE_PATH is unset or blank', () => {
      vi.stubEnv('NODE_ENV', 'production');

      expect(resolveLogPath()).toBe(join(tmpdir(), 'weather-app.log'));
      if (process.platform === 'linux' && tmpdir() === '/tmp') {
        expect(resolveLogPath()).toBe('/tmp/weather-app.log');
      }

      vi.stubEnv('LOG_FILE_PATH', '   ');
      expect(resolveLogPath()).toBe(join(tmpdir(), 'weather-app.log'));
    });

    it('keeps the local backend/logs/app.log default outside production', () => {
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('LOG_FILE_PATH', '');

      expect(resolveLogPath()).toBe(join(process.cwd(), 'backend', 'logs', 'app.log'));
    });
  });

  it('stays silent and creates no directory or file in test mode', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-logger-test-'));
    try {
      const logPath = join(tempDir, 'nested', 'app.log');
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('LOG_FILE_PATH', logPath);

      expect(createDefaultStream()).toBeUndefined();
      expect(existsSync(join(tempDir, 'nested'))).toBe(false);
      expect(existsSync(logPath)).toBe(false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('falls back to stdout when the log directory cannot be created', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-logger-test-'));
    try {
      const blocker = join(tempDir, 'blocker');
      await writeFile(blocker, 'not a directory');
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('LOG_FILE_PATH', join(blocker, 'app.log'));
      const stdout = new FakeLogDestination();

      expect(createDefaultStream({ stdout })).toBe(stdout);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('falls back to stdout when opening the log file throws', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-logger-test-'));
    try {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('LOG_FILE_PATH', join(tempDir, 'logs', 'app.log'));
      const stdout = new FakeLogDestination();

      const stream = createDefaultStream({
        stdout,
        createFileStream: () => {
          throw new Error('EACCES');
        },
      });

      expect(stream).toBe(stdout);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('swallows file stream error events and keeps writing to stdout and file', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-logger-test-'));
    try {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('LOG_FILE_PATH', join(tempDir, 'app.log'));
      const stdout = new FakeLogDestination();
      const fileStream = new FakeLogDestination();

      const stream = createDefaultStream({
        stdout,
        createFileStream: () => fileStream,
      });

      expect(stream).toBeDefined();
      expect(stream).not.toBe(stdout);
      expect(() => fileStream.emit('error', new Error('disk full'))).not.toThrow();

      const testLogger = createLogger(stream, { level: 'info' });
      testLogger.info({ event: 'line' }, 'line');
      expect(stdout.chunks.join('')).toContain('"line"');
      expect(fileStream.chunks.join('')).toContain('"line"');
      (stream as unknown as MultiStreamLike).end();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('writes synchronously to the default file destination so exit does not lose lines', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-logger-test-'));
    const logPath = join(tempDir, 'nested', 'app.log');
    const stdout = new FakeLogDestination();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('LOG_FILE_PATH', logPath);
    const stream = createDefaultStream({ stdout });

    expect(stream).toBeDefined();
    const multi = stream as unknown as MultiStreamLike;
    try {
      const testLogger = createLogger(multi, { level: 'info' });
      testLogger.info({ event: 'shutdown' }, 'shutdown line');

      // The file must already contain the line without awaiting a flush.
      expect(readFileSync(logPath, 'utf8')).toContain('shutdown line');
      expect(stdout.chunks.join('')).toContain('shutdown line');
      const fileStream = multi.streams.find((entry) => entry.stream !== stdout)?.stream;
      expect(fileStream?.sync).toBe(true);
    } finally {
      await closeMultiStream(multi);
      await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
    }
  });
});
