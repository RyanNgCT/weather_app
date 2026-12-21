import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ResultSet, Row } from '@libsql/client/web';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDatabaseAdapter,
  createLocalAdapter,
  createTursoAdapter,
  runMigrations,
  type BatchQuery,
  type DatabaseAdapter,
  type QueryMethod,
  type TursoClient,
} from './dbAdapter.js';
import { locations } from './schema.js';

const { createClientMock } = vi.hoisted(() => ({ createClientMock: vi.fn() }));

vi.mock('@libsql/client/web', () => ({
  createClient: createClientMock,
}));

const databaseUrl = 'libsql://weather-test.turso.io';
const authToken = 'test-turso-token';

describe('Turso database adapter', () => {
  beforeEach(() => {
    createClientMock.mockReset();
  });

  it('maps execute results to positional row values for run, get, all, and values', async () => {
    const client = createFakeTursoClient();
    const adapter = createTursoAdapter({ url: databaseUrl, authToken }, client);

    client.execute.mockResolvedValueOnce(makeResultSet([], []));
    await expect(
      adapter.query('INSERT INTO places (id, name) VALUES (?, ?)', [1, 'Bishan'], 'run'),
    ).resolves.toEqual({ rows: [] });
    expect(client.execute).toHaveBeenLastCalledWith({
      sql: 'INSERT INTO places (id, name) VALUES (?, ?)',
      args: [1, 'Bishan'],
    });

    client.execute.mockResolvedValueOnce(makeResultSet(['id', 'name'], [[1, 'Bishan']]));
    await expect(
      adapter.query('SELECT id, name FROM places WHERE id = ?', [1], 'get'),
    ).resolves.toEqual({ rows: [1, 'Bishan'] });

    client.execute.mockResolvedValueOnce(makeResultSet(['id', 'name'], []));
    const missing = await adapter.query('SELECT id, name FROM places WHERE id = ?', [99], 'get');
    expect(missing.rows).toBeUndefined();

    client.execute.mockResolvedValueOnce(
      makeResultSet(
        ['id', 'name'],
        [
          [1, 'Bishan'],
          [2, 'Tampines'],
        ],
      ),
    );
    await expect(
      adapter.query('SELECT id, name FROM places ORDER BY id', [], 'all'),
    ).resolves.toEqual({
      rows: [
        [1, 'Bishan'],
        [2, 'Tampines'],
      ],
    });

    client.execute.mockResolvedValueOnce(
      makeResultSet(
        ['name', 'id'],
        [
          ['Bishan', 1],
          ['Tampines', 2],
        ],
      ),
    );
    await expect(
      adapter.query('SELECT name, id FROM places ORDER BY id', [], 'values'),
    ).resolves.toEqual({
      rows: [
        ['Bishan', 1],
        ['Tampines', 2],
      ],
    });
  });

  it('maps and executes batches through the libsql batch client', async () => {
    const client = createFakeTursoClient();
    const adapter = createTursoAdapter({ url: databaseUrl, authToken }, client);
    client.batch.mockResolvedValueOnce([
      makeResultSet([], []),
      makeResultSet(['id', 'name'], [[1, 'Bishan']]),
      makeResultSet(['id', 'name'], []),
      makeResultSet(
        ['id', 'name'],
        [
          [1, 'Bishan'],
          [2, 'Tampines'],
        ],
      ),
      makeResultSet(['name'], [['Bishan']]),
    ]);

    const results = await adapter.batch([
      { sql: 'INSERT INTO places (id, name) VALUES (?, ?)', params: [1, 'Bishan'], method: 'run' },
      { sql: 'SELECT id, name FROM places WHERE id = ?', params: [1], method: 'get' },
      { sql: 'SELECT id, name FROM places WHERE id = ?', params: [99], method: 'get' },
      { sql: 'SELECT id, name FROM places ORDER BY id', params: [], method: 'all' },
      { sql: 'SELECT name FROM places WHERE id = ?', params: [1], method: 'values' },
    ]);

    expect(client.batch).toHaveBeenCalledExactlyOnceWith([
      { sql: 'INSERT INTO places (id, name) VALUES (?, ?)', args: [1, 'Bishan'] },
      { sql: 'SELECT id, name FROM places WHERE id = ?', args: [1] },
      { sql: 'SELECT id, name FROM places WHERE id = ?', args: [99] },
      { sql: 'SELECT id, name FROM places ORDER BY id', args: [] },
      { sql: 'SELECT name FROM places WHERE id = ?', args: [1] },
    ]);
    expect(client.execute).not.toHaveBeenCalled();
    expect(results[0]).toEqual({ rows: [] });
    expect(results[1]).toEqual({ rows: [1, 'Bishan'] });
    expect(results[2].rows).toBeUndefined();
    expect(results[3]).toEqual({
      rows: [
        [1, 'Bishan'],
        [2, 'Tampines'],
      ],
    });
    expect(results[4]).toEqual({ rows: [['Bishan']] });

    await expect(adapter.batch([])).resolves.toEqual([]);
    expect(client.batch).toHaveBeenCalledOnce();
  });

  it('closes the injected Turso client', async () => {
    const client = createFakeTursoClient();
    const adapter = createTursoAdapter({ url: databaseUrl, authToken }, client);

    await adapter.close();

    expect(client.close).toHaveBeenCalledOnce();
  });

  it('creates a web libsql client from config credentials when no client is injected', async () => {
    const client = createFakeTursoClient();
    createClientMock.mockReturnValue(client);
    client.execute.mockResolvedValueOnce(makeResultSet(['ok'], [[1]]));

    const adapter = createDatabaseAdapter({ kind: 'turso', url: databaseUrl, authToken });

    expect(createClientMock).toHaveBeenCalledExactlyOnceWith({
      url: databaseUrl,
      authToken,
    });
    await expect(adapter.query('SELECT 1 AS ok', [], 'get')).resolves.toEqual({ rows: [1] });
    await adapter.close();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('uses an injected Turso client without creating a web client', async () => {
    const client = createFakeTursoClient();
    client.execute.mockResolvedValueOnce(makeResultSet(['id'], [[7]]));

    const adapter = createDatabaseAdapter(
      { kind: 'turso', url: databaseUrl, authToken },
      { tursoClient: client },
    );

    expect(createClientMock).not.toHaveBeenCalled();
    await expect(adapter.query('SELECT id FROM places', [], 'all')).resolves.toEqual({
      rows: [[7]],
    });
  });
});

describe('local database adapter', () => {
  let tempDir: string;
  let databasePath: string;
  let adapter: DatabaseAdapter;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-db-adapter-test-'));
    databasePath = join(tempDir, 'nested', 'weather.db');
    adapter = createDatabaseAdapter({ kind: 'local', path: databasePath });
  });

  afterAll(async () => {
    await adapter.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('creates the parent directory, enables WAL, and supports run, get, all, and values', async () => {
    expect(existsSync(databasePath)).toBe(true);

    await expect(adapter.query('PRAGMA journal_mode', [], 'get')).resolves.toEqual({
      rows: ['wal'],
    });
    await expect(
      adapter.query('CREATE TABLE places (id INTEGER PRIMARY KEY, name TEXT NOT NULL)', [], 'run'),
    ).resolves.toEqual({ rows: [] });
    await adapter.query('INSERT INTO places (id, name) VALUES (?, ?)', [1, 'Bishan'], 'run');
    await adapter.query('INSERT INTO places (id, name) VALUES (?, ?)', [2, 'Tampines'], 'run');

    await expect(
      adapter.query('SELECT id, name FROM places WHERE id = ?', [1], 'get'),
    ).resolves.toEqual({ rows: [1, 'Bishan'] });
    const missing = await adapter.query('SELECT id, name FROM places WHERE id = ?', [99], 'get');
    expect(missing.rows).toBeUndefined();
    await expect(
      adapter.query('SELECT id, name FROM places ORDER BY id', [], 'all'),
    ).resolves.toEqual({
      rows: [
        [1, 'Bishan'],
        [2, 'Tampines'],
      ],
    });
    await expect(
      adapter.query('SELECT name, id FROM places ORDER BY id', [], 'values'),
    ).resolves.toEqual({
      rows: [
        ['Bishan', 1],
        ['Tampines', 2],
      ],
    });
  });

  it('supports batched queries with the same row shapes', async () => {
    const results = await adapter.batch([
      { sql: 'INSERT INTO places (id, name) VALUES (?, ?)', params: [3, 'Jurong'], method: 'run' },
      { sql: 'SELECT id, name FROM places WHERE id = ?', params: [3], method: 'get' },
      { sql: 'SELECT id, name FROM places WHERE id = ?', params: [404], method: 'get' },
      { sql: 'SELECT id, name FROM places ORDER BY id', params: [], method: 'all' },
      { sql: 'SELECT name FROM places WHERE id = ?', params: [3], method: 'values' },
    ]);

    expect(results[0]).toEqual({ rows: [] });
    expect(results[1]).toEqual({ rows: [3, 'Jurong'] });
    expect(results[2].rows).toBeUndefined();
    expect(results[3]).toEqual({
      rows: [
        [1, 'Bishan'],
        [2, 'Tampines'],
        [3, 'Jurong'],
      ],
    });
    expect(results[4]).toEqual({ rows: [['Jurong']] });
  });

  it('closes the database connection', async () => {
    const closeAdapter = createLocalAdapter(join(tempDir, 'close', 'weather.db'));
    await closeAdapter.query('CREATE TABLE t (id INTEGER)', [], 'run');

    await closeAdapter.close();

    await expect(closeAdapter.query('SELECT * FROM t', [], 'all')).rejects.toThrow();
  });

  it('applies Drizzle migrations and supports Drizzle queries through the adapter', async () => {
    const migrationAdapter = createLocalAdapter(join(tempDir, 'migrations', 'weather.db'));
    const migrationsFolder = join(process.cwd(), 'backend', 'drizzle');
    try {
      await runMigrations(migrationAdapter, migrationsFolder);
      const tables = await migrationAdapter.query(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
        [],
        'all',
      );
      expect(tables.rows).toContainEqual(['__drizzle_migrations']);
      expect(tables.rows).toContainEqual(['locations']);

      const db = drizzle(migrationAdapter.query, migrationAdapter.batch, {
        schema: { locations },
      });
      await db
        .insert(locations)
        .values({
          latitude: 1.35,
          longitude: 103.85,
          createdAt: '2026-01-01T00:00:00',
          forecastPeriods: [],
          dailyForecast: [],
        })
        .run();
      const saved = await db.select().from(locations).get();
      expect(saved).toMatchObject({ latitude: 1.35, longitude: 103.85 });

      const batchResults = await db.batch([
        db.select({ latitude: locations.latitude }).from(locations),
        db.select({ longitude: locations.longitude }).from(locations),
      ]);
      expect(batchResults).toEqual([[{ latitude: 1.35 }], [{ longitude: 103.85 }]]);

      await expect(runMigrations(migrationAdapter, migrationsFolder)).resolves.toBeUndefined();
    } finally {
      await migrationAdapter.close();
    }
  });

  it('rolls back the whole local batch when a statement fails', async () => {
    const rollbackAdapter = createLocalAdapter(join(tempDir, 'rollback', 'weather.db'));
    try {
      await rollbackAdapter.query(
        'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)',
        [],
        'run',
      );

      await expect(
        rollbackAdapter.batch([
          {
            sql: 'INSERT INTO items (id, name) VALUES (?, ?)',
            params: [1, 'First'],
            method: 'run',
          },
          {
            sql: 'INSERT INTO items (id, name) VALUES (?, ?)',
            params: [1, 'Duplicate'],
            method: 'run',
          },
        ]),
      ).rejects.toThrow();

      await expect(rollbackAdapter.query('SELECT id, name FROM items', [], 'all')).resolves.toEqual(
        { rows: [] },
      );
      await rollbackAdapter.query('INSERT INTO items (id, name) VALUES (?, ?)', [2, 'Usable'], 'run');
      await expect(rollbackAdapter.query('SELECT id, name FROM items', [], 'all')).resolves.toEqual({
        rows: [[2, 'Usable']],
      });
    } finally {
      await rollbackAdapter.close();
    }
  });

  it('binds parameters for run statements instead of executing SQL text', async () => {
    const bindingAdapter = createLocalAdapter(join(tempDir, 'bindings', 'weather.db'));
    const suspiciousName = "'); DROP TABLE places; --";
    try {
      await bindingAdapter.query(
        'CREATE TABLE places (id INTEGER PRIMARY KEY, name TEXT NOT NULL)',
        [],
        'run',
      );
      await bindingAdapter.query(
        'INSERT INTO places (id, name) VALUES (?, ?)',
        [1, suspiciousName],
        'run',
      );

      await expect(
        bindingAdapter.query('SELECT name FROM places WHERE id = ?', [1], 'get'),
      ).resolves.toEqual({ rows: [suspiciousName] });
      await expect(
        bindingAdapter.query(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'places'",
          [],
          'all',
        ),
      ).resolves.toEqual({ rows: [['places']] });
    } finally {
      await bindingAdapter.close();
    }
  });

  it('executes multi-statement migration chunks through the local adapter', async () => {
    const multiStatementAdapter = createLocalAdapter(
      join(tempDir, 'multi-statement-migration', 'weather.db'),
    );
    const stubDir = await mkdtemp(join(tmpdir(), 'weather-starter-multi-migration-test-'));
    try {
      const migrationsFolder = await writeTestMigrations(stubDir, [
        {
          tag: '0000_chunk',
          when: 1700000000000,
          sql: "CREATE TABLE chunked_items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);\nCREATE UNIQUE INDEX chunked_items_name_unique ON chunked_items (name);\n--> statement-breakpoint\nINSERT INTO chunked_items (id, name) VALUES (1, 'Bishan');\n",
        },
      ]);

      await runMigrations(multiStatementAdapter, migrationsFolder);

      await expect(
        multiStatementAdapter.query(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'chunked_items'",
          [],
          'get',
        ),
      ).resolves.toEqual({ rows: ['chunked_items'] });
      await expect(
        multiStatementAdapter.query(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'chunked_items_name_unique'",
          [],
          'get',
        ),
      ).resolves.toEqual({ rows: ['chunked_items_name_unique'] });
      await expect(
        multiStatementAdapter.query('SELECT id, name FROM chunked_items', [], 'all'),
      ).resolves.toEqual({ rows: [[1, 'Bishan']] });
      const migrations = await multiStatementAdapter.query(
        'SELECT hash, created_at FROM __drizzle_migrations',
        [],
        'all',
      );
      expect(migrations.rows).toHaveLength(1);
    } finally {
      await multiStatementAdapter.close();
      await rm(stubDir, { recursive: true, force: true });
    }
  });

  it('rolls back a failed migration without leaving partial schema or migration records', async () => {
    const failedAdapter = createLocalAdapter(join(tempDir, 'failed-migration', 'weather.db'));
    const stubDir = await mkdtemp(join(tmpdir(), 'weather-starter-failed-migration-test-'));
    try {
      const migrationsFolder = await writeTestMigrations(stubDir, [
        {
          tag: '0000_first',
          when: 1700000000000,
          sql: 'CREATE TABLE first_table (id INTEGER);\n',
        },
        {
          tag: '0001_second',
          when: 1700000001000,
          sql: 'CREATE TABLE second_table (id INTEGER);\n--> statement-breakpoint\nINSERT INTO missing_table (id) VALUES (1);\n',
        },
      ]);

      await expect(runMigrations(failedAdapter, migrationsFolder)).rejects.toThrow();

      await expect(
        failedAdapter.query(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('first_table', 'second_table')",
          [],
          'all',
        ),
      ).resolves.toEqual({ rows: [] });
      await expect(
        failedAdapter.query('SELECT id, hash, created_at FROM __drizzle_migrations', [], 'all'),
      ).resolves.toEqual({ rows: [] });
      await expect(failedAdapter.query('SELECT 1 AS ok', [], 'get')).resolves.toEqual({
        rows: [1],
      });
    } finally {
      await failedAdapter.close();
      await rm(stubDir, { recursive: true, force: true });
    }
  });

  it('passes trimmed pending migration statements to one transactional batch', async () => {
    const stubDir = await mkdtemp(join(tmpdir(), 'weather-starter-migrations-test-'));
    const queryCalls: Array<{ sql: string; params: unknown[]; method: QueryMethod }> = [];
    const batchCalls: BatchQuery[][] = [];
    const migrationAdapter: DatabaseAdapter = {
      query: vi.fn(async (sql: string, params: unknown[], method: QueryMethod) => {
        queryCalls.push({ sql, params, method });
        return { rows: [] };
      }),
      batch: vi.fn(async (queries: BatchQuery[]) => {
        batchCalls.push(queries);
        return [];
      }),
      close: vi.fn(async () => {}),
    };

    try {
      const migrationsFolder = await writeTestMigrations(stubDir, [
        {
          tag: '0000_test',
          when: 1700000000000,
          sql: 'CREATE TABLE first (id INTEGER);\n--> statement-breakpoint\n   \n--> statement-breakpoint\nCREATE TABLE second (id INTEGER);\n',
        },
      ]);

      await runMigrations(migrationAdapter, migrationsFolder);

      expect(queryCalls).toHaveLength(2);
      expect(queryCalls[0].sql).toContain('__drizzle_migrations');
      expect(queryCalls[0].method).toBe('run');
      expect(queryCalls[1].sql).toMatch(/^SELECT id, hash, created_at FROM/);
      expect(queryCalls[1].method).toBe('values');

      expect(batchCalls).toHaveLength(1);
      expect(batchCalls[0]).toEqual([
        { sql: 'CREATE TABLE first (id INTEGER);', params: [], method: 'run' },
        { sql: 'CREATE TABLE second (id INTEGER);', params: [], method: 'run' },
        {
          sql: expect.stringMatching(/^INSERT INTO `__drizzle_migrations`/),
          params: [],
          method: 'run',
        },
      ]);
      expect(
        batchCalls[0].every((item) => item.sql.length > 0 && item.sql === item.sql.trim()),
      ).toBe(true);
    } finally {
      await rm(stubDir, { recursive: true, force: true });
    }
  });

  it('does not call batch when there are no pending migration statements', async () => {
    const stubDir = await mkdtemp(join(tmpdir(), 'weather-starter-no-migrations-test-'));
    const migrationAdapter: DatabaseAdapter = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('SELECT id, hash, created_at')) {
          return { rows: [[1, 'existing-hash', 1700000000000]] };
        }
        return { rows: [] };
      }),
      batch: vi.fn(async () => []),
      close: vi.fn(async () => {}),
    };

    try {
      const migrationsFolder = await writeTestMigrations(stubDir, [
        {
          tag: '0000_test',
          when: 1700000000000,
          sql: 'CREATE TABLE first (id INTEGER);\n',
        },
      ]);

      await runMigrations(migrationAdapter, migrationsFolder);

      expect(migrationAdapter.batch).not.toHaveBeenCalled();
    } finally {
      await rm(stubDir, { recursive: true, force: true });
    }
  });
});

async function writeTestMigrations(
  root: string,
  entries: Array<{ tag: string; when: number; sql: string }>,
): Promise<string> {
  const migrationsFolder = join(root, 'drizzle');
  await mkdir(join(migrationsFolder, 'meta'), { recursive: true });
  await writeFile(
    join(migrationsFolder, 'meta', '_journal.json'),
    JSON.stringify({
      version: '7',
      dialect: 'sqlite',
      entries: entries.map((entry, idx) => ({
        idx,
        version: '6',
        when: entry.when,
        tag: entry.tag,
      })),
    }),
  );
  await Promise.all(
    entries.map((entry) => writeFile(join(migrationsFolder, `${entry.tag}.sql`), entry.sql)),
  );
  return migrationsFolder;
}

function createFakeTursoClient() {
  return {
    execute: vi.fn<TursoClient['execute']>(),
    batch: vi.fn<TursoClient['batch']>(),
    close: vi.fn<TursoClient['close']>(),
  };
}

function makeResultSet(columns: string[], rowValues: unknown[][]): ResultSet {
  const rows = rowValues.map((values) => {
    const row: Record<string | number, unknown> = { length: values.length };
    values.forEach((value, index) => {
      row[index] = value;
      row[columns[index]] = value;
    });
    return row as unknown as Row;
  });

  return {
    columns,
    columnTypes: columns.map(() => 'text'),
    rows,
    rowsAffected: 0,
    lastInsertRowid: undefined,
    toJSON: () => ({}),
  } as ResultSet;
}
