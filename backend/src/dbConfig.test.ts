import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DatabaseConfigError,
  resolveDatabaseConfig,
  type ResolveDatabaseConfigOptions,
} from './dbConfig.js';

const cwd = resolve('repo-root');
const databaseUrl = 'libsql://weather-secret.turso.io';
const authToken = 'super-secret-auth-token';

describe('resolveDatabaseConfig', () => {
  it('defaults to local SQLite under backend/weather.db', () => {
    expect(resolveDatabaseConfig({}, { cwd })).toEqual({
      kind: 'local',
      path: join(cwd, 'backend', 'weather.db'),
    });
    expect(resolveDatabaseConfig({})).toEqual({
      kind: 'local',
      path: join(process.cwd(), 'backend', 'weather.db'),
    });
  });

  it('uses a non-empty DATABASE_PATH override', () => {
    expect(resolveDatabaseConfig({ DATABASE_PATH: '  C:/data/weather.db  ' }, { cwd })).toEqual({
      kind: 'local',
      path: 'C:/data/weather.db',
    });
  });

  it('treats empty and whitespace-only settings as absent', () => {
    expect(
      resolveDatabaseConfig(
        {
          DATABASE_PATH: '   ',
          TURSO_DATABASE_URL: '  ',
          TURSO_AUTH_TOKEN: '\t',
          DATABASE_REQUIRE_REMOTE: '  ',
        },
        { cwd },
      ),
    ).toEqual({ kind: 'local', path: join(cwd, 'backend', 'weather.db') });
  });

  it('selects Turso when both credentials are non-empty', () => {
    expect(
      resolveDatabaseConfig(
        {
          NODE_ENV: 'production',
          TURSO_DATABASE_URL: `  ${databaseUrl}  `,
          TURSO_AUTH_TOKEN: `  ${authToken}  `,
        },
        { cwd },
      ),
    ).toEqual({ kind: 'turso', url: databaseUrl, authToken });
  });

  it.each(['libsql://weather.turso.io', 'https://weather.turso.io'])(
    'accepts a libsql or https Turso URL: %s',
    (url) => {
      expect(
        resolveDatabaseConfig({
          NODE_ENV: 'production',
          TURSO_DATABASE_URL: url,
          TURSO_AUTH_TOKEN: 'test-token',
        }),
      ).toEqual({ kind: 'turso', url, authToken: 'test-token' });
    },
  );

  it.each([
    ['only TURSO_DATABASE_URL is set', { TURSO_DATABASE_URL: databaseUrl }],
    ['only TURSO_AUTH_TOKEN is set', { TURSO_AUTH_TOKEN: authToken }],
    ['the auth token is whitespace', { TURSO_DATABASE_URL: databaseUrl, TURSO_AUTH_TOKEN: '   ' }],
    ['the URL is whitespace', { TURSO_DATABASE_URL: '   ', TURSO_AUTH_TOKEN: authToken }],
  ])('fails without revealing secrets when %s', (_label, env) => {
    expectConfigError(env, /Incomplete Turso configuration/);
  });

  it.each([
    ['an invalid URL', 'not-a-valid-url-secret'],
    ['an unsupported scheme', 'postgres://user:db-secret@example.com/weather'],
    ['a local file URL', 'file:///tmp/weather-secret.db'],
    ['an insecure http URL', 'http://weather.turso.io'],
    ['a URL without a host', 'libsql:///weather-secret.db'],
  ])('rejects %s without echoing the URL', (_label, url) => {
    expectConfigError(
      { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: authToken },
      /TURSO_DATABASE_URL must be a valid libsql:\/\/ or https:\/\/ URL/,
    );
  });

  it('fails when DATABASE_REQUIRE_REMOTE=true without Turso credentials', () => {
    expectConfigError(
      { DATABASE_REQUIRE_REMOTE: ' TRUE ' },
      /Remote database storage is required/,
    );
    expectConfigError(
      {
        DATABASE_REQUIRE_REMOTE: 'true',
        TURSO_DATABASE_URL: '   ',
        TURSO_AUTH_TOKEN: '   ',
      },
      /Remote database storage is required/,
    );
  });

  it('allows local SQLite when DATABASE_REQUIRE_REMOTE is false or unset', () => {
    expect(resolveDatabaseConfig({ DATABASE_REQUIRE_REMOTE: 'false' }, { cwd })).toEqual({
      kind: 'local',
      path: join(cwd, 'backend', 'weather.db'),
    });
  });

  it('allows Turso when DATABASE_REQUIRE_REMOTE=true and credentials are complete', () => {
    expect(
      resolveDatabaseConfig(
        {
          NODE_ENV: 'production',
          DATABASE_REQUIRE_REMOTE: 'true',
          TURSO_DATABASE_URL: databaseUrl,
          TURSO_AUTH_TOKEN: authToken,
        },
        { cwd },
      ),
    ).toEqual({ kind: 'turso', url: databaseUrl, authToken });
  });

  it('supports requiring remote storage through options', () => {
    expectConfigError({}, /Remote database storage is required/, { requireRemote: true });
    expect(
      resolveDatabaseConfig(
        { TURSO_DATABASE_URL: databaseUrl, TURSO_AUTH_TOKEN: authToken },
        { cwd, requireRemote: true },
      ),
    ).toEqual({ kind: 'turso', url: databaseUrl, authToken });
  });

  it('rejects hosted credentials when NODE_ENV=test', () => {
    expectConfigError(
      {
        NODE_ENV: 'test',
        TURSO_DATABASE_URL: databaseUrl,
        TURSO_AUTH_TOKEN: authToken,
      },
      /not allowed when NODE_ENV=test/,
    );
    expectConfigError(
      { NODE_ENV: 'test', TURSO_AUTH_TOKEN: authToken },
      /not allowed when NODE_ENV=test/,
    );
    expectConfigError(
      {
        NODE_ENV: 'test',
        TURSO_DATABASE_URL: databaseUrl,
        TURSO_AUTH_TOKEN: authToken,
      },
      /not allowed when NODE_ENV=test/,
      { requireRemote: true },
    );
  });

  it('cannot select hosted storage with credentials in the actual test environment', () => {
    expect(process.env.NODE_ENV).toBe('test');
    expectConfigError(
      {
        ...process.env,
        TURSO_DATABASE_URL: databaseUrl,
        TURSO_AUTH_TOKEN: authToken,
      },
      /not allowed when NODE_ENV=test/,
    );
  });

  it('keeps local SQLite available in tests when hosted settings are empty', () => {
    expect(
      resolveDatabaseConfig(
        {
          NODE_ENV: 'test',
          DATABASE_PATH: '  /tmp/weather-test.db  ',
          TURSO_DATABASE_URL: ' ',
          TURSO_AUTH_TOKEN: ' ',
        },
        { cwd },
      ),
    ).toEqual({ kind: 'local', path: '/tmp/weather-test.db' });
  });
});

function expectConfigError(
  env: Record<string, string | undefined>,
  messagePattern: RegExp,
  options: ResolveDatabaseConfigOptions = {},
): DatabaseConfigError {
  let caught: unknown;
  try {
    resolveDatabaseConfig(env, { cwd, ...options });
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(DatabaseConfigError);
  const error = caught as DatabaseConfigError;
  expect(error.message).toMatch(messagePattern);
  for (const value of [env.TURSO_DATABASE_URL, env.TURSO_AUTH_TOKEN]) {
    const trimmed = value?.trim();
    if (trimmed) {
      expect(error.message).not.toContain(trimmed);
    }
  }
  return error;
}
