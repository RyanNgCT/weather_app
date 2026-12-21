import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLocalAdapter,
  type BatchQuery,
  type DatabaseAdapter,
  type QueryMethod,
} from './dbAdapter.js';
import { type DatabaseConfig } from './dbConfig.js';
import { parseMigrateArgs, runMigrateCli } from './migrate.js';
import { defaultMigrationsFolder, verifySchema } from './schemaVerification.js';

const migrationsFolder = join(process.cwd(), 'backend', 'drizzle');
const databaseUrl = 'libsql://weather-secret.turso.io';
const authToken = 'super-secret-auth-token';

describe('explicit migration CLI', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-migrate-cli-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  function collectOutput() {
    const logs: string[] = [];
    const errors: string[] = [];
    return {
      logs,
      errors,
      log: (line: string) => logs.push(line),
      errorLog: (line: string) => errors.push(line),
    };
  }

  it('parses only the supported migration arguments', () => {
    expect(parseMigrateArgs([])).toEqual({ hosted: false });
    expect(parseMigrateArgs(['--hosted'])).toEqual({ hosted: true });
    expect(() => parseMigrateArgs(['--unknown'])).toThrow(/Unsupported migration argument/);
  });

  it('applies migrations to a local temporary database and re-runs idempotently', async () => {
    const databasePath = join(tempDir, 'local.db');
    const output = collectOutput();
    const options = {
      env: { NODE_ENV: 'test', DATABASE_PATH: databasePath },
      args: [],
      migrationsFolder,
      log: output.log,
      errorLog: output.errorLog,
    };

    await expect(runMigrateCli(options)).resolves.toBe(0);
    expect(output.errors).toEqual([]);
    expect(output.logs).toEqual(['Database migrations applied successfully (target: local).']);
    expect(output.logs.join('\n')).not.toContain(databasePath);

    const adapter = createLocalAdapter(databasePath);
    try {
      await expect(verifySchema(adapter, migrationsFolder)).resolves.toBeUndefined();
      const migrations = await adapter.query(
        'SELECT id, hash, created_at FROM __drizzle_migrations',
        [],
        'all',
      );
      expect(migrations.rows).toHaveLength(2);

      output.logs.length = 0;
      await expect(runMigrateCli(options)).resolves.toBe(0);
      expect(output.logs).toEqual(['Database migrations applied successfully (target: local).']);

      const migrationsAfterRerun = await adapter.query(
        'SELECT id, hash, created_at FROM __drizzle_migrations',
        [],
        'all',
      );
      expect(migrationsAfterRerun.rows).toHaveLength(2);
    } finally {
      await adapter.close();
    }
  });

  it('resolves bundled migrations relative to the module when process.cwd() changes', async () => {
    const originalCwd = process.cwd();
    const elsewhere = join(tempDir, 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    const databasePath = join(tempDir, 'cwd-independent.db');
    const output = collectOutput();

    try {
      process.chdir(elsewhere);
      expect(defaultMigrationsFolder()).toBe(join(originalCwd, 'backend', 'drizzle'));
      const code = await runMigrateCli({
        env: { NODE_ENV: 'test', DATABASE_PATH: databasePath },
        args: [],
        cwd: elsewhere,
        log: output.log,
        errorLog: output.errorLog,
      });
      expect(code).toBe(0);
      expect(output.errors).toEqual([]);
      expect(output.logs).toEqual(['Database migrations applied successfully (target: local).']);
    } finally {
      process.chdir(originalCwd);
    }

    const adapter = createLocalAdapter(databasePath);
    try {
      await expect(verifySchema(adapter, defaultMigrationsFolder())).resolves.toBeUndefined();
    } finally {
      await adapter.close();
    }
  });

  it.each([
    { label: 'db:migrate with Turso credentials', args: [] as string[], nodeEnv: 'production' },
    {
      label: 'db:migrate:hosted with Turso credentials',
      args: ['--hosted'],
      nodeEnv: 'production',
    },
    {
      label: 'db:migrate in development with Turso credentials',
      args: [] as string[],
      nodeEnv: 'development',
    },
  ])('$label selects the Turso adapter and closes it', async ({ args, nodeEnv }) => {
    const fakeAdapter = createFakeAdapter();
    const createAdapter = vi.fn((_config: DatabaseConfig) => fakeAdapter);
    const output = collectOutput();

    const code = await runMigrateCli({
      env: {
        NODE_ENV: nodeEnv,
        TURSO_DATABASE_URL: databaseUrl,
        TURSO_AUTH_TOKEN: authToken,
        DATABASE_PATH: join(tempDir, 'ignored-local.db'),
      },
      args,
      migrationsFolder,
      createAdapter,
      log: output.log,
      errorLog: output.errorLog,
    });

    expect(code).toBe(0);
    expect(createAdapter).toHaveBeenCalledExactlyOnceWith({
      kind: 'turso',
      url: databaseUrl,
      authToken,
    });
    expect(fakeAdapter.batch).toHaveBeenCalledOnce();
    expect(fakeAdapter.close).toHaveBeenCalledOnce();
    expect(output.errors).toEqual([]);
    expect(output.logs).toEqual(['Database migrations applied successfully (target: turso).']);
    expect(output.logs.join('\n')).not.toContain(databaseUrl);
    expect(output.logs.join('\n')).not.toContain(authToken);
  });

  it('fails --hosted without Turso credentials instead of falling back to local SQLite', async () => {
    const databasePath = join(tempDir, 'local-fallback.db');
    const fakeAdapter = createFakeAdapter();
    const createAdapter = vi.fn((_config: DatabaseConfig) => fakeAdapter);
    const output = collectOutput();

    const code = await runMigrateCli({
      env: {
        NODE_ENV: 'production',
        DATABASE_PATH: databasePath,
        DATABASE_REQUIRE_REMOTE: 'false',
      },
      args: ['--hosted'],
      migrationsFolder,
      createAdapter,
      log: output.log,
      errorLog: output.errorLog,
    });

    expect(code).toBe(1);
    expect(createAdapter).not.toHaveBeenCalled();
    expect(existsSync(databasePath)).toBe(false);
    expect(output.logs).toEqual([]);
    const errorOutput = output.errors.join('\n');
    expect(errorOutput).toMatch(/Database migration configuration error/);
    expect(errorOutput).toMatch(/Remote database storage is required/);
    expect(errorOutput).not.toContain(databasePath);
    expect(fakeAdapter.close).not.toHaveBeenCalled();
  });

  it('fails clearly for incomplete Turso credentials without echoing secrets', async () => {
    const createAdapter = vi.fn((_config: DatabaseConfig) => createFakeAdapter());

    for (const env of [
      { NODE_ENV: 'production', TURSO_DATABASE_URL: databaseUrl },
      { NODE_ENV: 'production', TURSO_AUTH_TOKEN: authToken },
    ]) {
      const output = collectOutput();
      const code = await runMigrateCli({
        env,
        args: ['--hosted'],
        migrationsFolder,
        createAdapter,
        log: output.log,
        errorLog: output.errorLog,
      });

      expect(code).toBe(1);
      expect(createAdapter).not.toHaveBeenCalled();
      const errorOutput = output.errors.join('\n');
      expect(errorOutput).toMatch(/Incomplete Turso configuration/);
      expect(errorOutput).not.toContain(databaseUrl);
      expect(errorOutput).not.toContain(authToken);
    }
  });

  it.each([
    { label: 'db:migrate', args: [] as string[] },
    { label: 'db:migrate:hosted', args: ['--hosted'] },
  ])('fails when hosted credentials are present in NODE_ENV=test ($label)', async ({ args }) => {
    const createAdapter = vi.fn((_config: DatabaseConfig) => createFakeAdapter());
    const output = collectOutput();

    const code = await runMigrateCli({
      env: {
        NODE_ENV: 'test',
        TURSO_DATABASE_URL: databaseUrl,
        TURSO_AUTH_TOKEN: authToken,
      },
      args,
      migrationsFolder,
      createAdapter,
      log: output.log,
      errorLog: output.errorLog,
    });

    expect(code).toBe(1);
    expect(createAdapter).not.toHaveBeenCalled();
    const errorOutput = output.errors.join('\n');
    expect(errorOutput).toMatch(/not allowed when NODE_ENV=test/);
    expect(errorOutput).not.toContain(databaseUrl);
    expect(errorOutput).not.toContain(authToken);
  });

  it('honors DATABASE_REQUIRE_REMOTE=true without Turso credentials', async () => {
    const createAdapter = vi.fn((_config: DatabaseConfig) => createFakeAdapter());
    const output = collectOutput();

    const code = await runMigrateCli({
      env: {
        NODE_ENV: 'production',
        DATABASE_REQUIRE_REMOTE: 'true',
        DATABASE_PATH: join(tempDir, 'local.db'),
      },
      args: [],
      migrationsFolder,
      createAdapter,
      log: output.log,
      errorLog: output.errorLog,
    });

    expect(code).toBe(1);
    expect(createAdapter).not.toHaveBeenCalled();
    expect(output.errors.join('\n')).toMatch(/Remote database storage is required/);
  });

  it('rejects unsupported arguments without connecting or echoing the value', async () => {
    const databasePath = join(tempDir, 'never-created.db');
    const createAdapter = vi.fn((_config: DatabaseConfig) => createFakeAdapter());
    const output = collectOutput();

    const code = await runMigrateCli({
      env: { NODE_ENV: 'test', DATABASE_PATH: databasePath },
      args: ['--host', 'secret-argument-value'],
      migrationsFolder,
      createAdapter,
      log: output.log,
      errorLog: output.errorLog,
    });

    expect(code).toBe(1);
    expect(createAdapter).not.toHaveBeenCalled();
    expect(existsSync(databasePath)).toBe(false);
    expect(output.logs).toEqual([]);
    const errorOutput = output.errors.join('\n');
    expect(errorOutput).toBe(
      'Database migration failed: Unsupported migration argument. Supported arguments: --hosted.',
    );
  });

  it('closes the adapter and logs only a safe error when migration fails', async () => {
    const rawFailure = new Error(`connection failed for ${databaseUrl} with ${authToken}`);
    const fakeAdapter = createFakeAdapter({ batchError: rawFailure });
    const createAdapter = vi.fn((_config: DatabaseConfig) => fakeAdapter);
    const output = collectOutput();

    const code = await runMigrateCli({
      env: {
        NODE_ENV: 'production',
        TURSO_DATABASE_URL: databaseUrl,
        TURSO_AUTH_TOKEN: authToken,
      },
      args: ['--hosted'],
      migrationsFolder,
      createAdapter,
      log: output.log,
      errorLog: output.errorLog,
    });

    expect(code).toBe(1);
    expect(fakeAdapter.batch).toHaveBeenCalledOnce();
    expect(fakeAdapter.close).toHaveBeenCalledOnce();
    expect(output.logs).toEqual([]);
    expect(output.errors).toHaveLength(1);
    const errorOutput = output.errors.join('\n');
    expect(errorOutput).toMatch(/Database migration failed unexpectedly \(Error\)/);
    expect(errorOutput).not.toContain('connection failed');
    expect(errorOutput).not.toContain(databaseUrl);
    expect(errorOutput).not.toContain(authToken);
  });

  it('reports configuration failures as safe configuration errors', async () => {
    const fakeAdapter = createFakeAdapter();
    const output = collectOutput();

    await expect(
      runMigrateCli({
        env: { NODE_ENV: 'production' },
        args: ['--hosted'],
        migrationsFolder,
        createAdapter: () => fakeAdapter,
        log: output.log,
        errorLog: output.errorLog,
      }),
    ).resolves.toBe(1);

    expect(output.errors.join('\n')).toMatch(
      /^Database migration configuration error: Remote database storage is required/,
    );
    expect(fakeAdapter.close).not.toHaveBeenCalled();
  });
});

function createFakeAdapter(options: { batchError?: Error } = {}): DatabaseAdapter {
  const adapter: DatabaseAdapter = {
    query: vi.fn(async (_sql: string, _params: unknown[], _method: QueryMethod) => ({
      rows: [] as unknown[],
    })),
    batch: vi.fn(async (queries: BatchQuery[]) => {
      if (options.batchError) {
        throw options.batchError;
      }
      return queries.map(() => ({ rows: [] as unknown[] }));
    }),
    close: vi.fn(async () => {}),
  };
  return adapter;
}
