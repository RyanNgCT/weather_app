import { Writable } from 'node:stream';
import express from 'express';
import pinoHttpModule from 'pino-http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.js';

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
