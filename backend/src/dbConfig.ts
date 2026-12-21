import { join } from 'node:path';

export type DatabaseConfig =
  | { kind: 'local'; path: string }
  | { kind: 'turso'; url: string; authToken: string };

export interface ResolveDatabaseConfigOptions {
  requireRemote?: boolean;
  cwd?: string;
}

type Env = Record<string, string | undefined>;

export class DatabaseConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseConfigError';
  }
}

export function resolveDatabaseConfig(
  env: Env = process.env,
  options: ResolveDatabaseConfigOptions = {},
): DatabaseConfig {
  const tursoUrl = readEnv(env.TURSO_DATABASE_URL);
  const tursoAuthToken = readEnv(env.TURSO_AUTH_TOKEN);
  const requireRemote =
    options.requireRemote === true ||
    readEnv(env.DATABASE_REQUIRE_REMOTE)?.toLowerCase() === 'true';
  const isTest = readEnv(env.NODE_ENV) === 'test';

  const hasTursoUrl = tursoUrl !== undefined;
  const hasTursoToken = tursoAuthToken !== undefined;

  if (isTest && (hasTursoUrl || hasTursoToken)) {
    throw new DatabaseConfigError(
      'Hosted database credentials are not allowed when NODE_ENV=test; use local SQLite for tests.',
    );
  }

  if (hasTursoUrl !== hasTursoToken) {
    throw new DatabaseConfigError(
      'Incomplete Turso configuration: TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must both be set.',
    );
  }

  if (tursoUrl !== undefined && tursoAuthToken !== undefined) {
    validateTursoUrl(tursoUrl);
    return { kind: 'turso', url: tursoUrl, authToken: tursoAuthToken };
  }

  if (requireRemote) {
    throw new DatabaseConfigError(
      'Remote database storage is required, but Turso is not configured; set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN.',
    );
  }

  const databasePath = readEnv(env.DATABASE_PATH);
  return {
    kind: 'local',
    path: databasePath ?? join(options.cwd ?? process.cwd(), 'backend', 'weather.db'),
  };
}

function readEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function validateTursoUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new DatabaseConfigError(
      'TURSO_DATABASE_URL must be a valid libsql:// or https:// URL.',
    );
  }

  if (
    (parsed.protocol !== 'libsql:' && parsed.protocol !== 'https:') ||
    parsed.hostname.length === 0
  ) {
    throw new DatabaseConfigError(
      'TURSO_DATABASE_URL must be a valid libsql:// or https:// URL.',
    );
  }
}
