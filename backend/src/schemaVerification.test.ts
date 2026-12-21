import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ResultSet, Row } from '@libsql/client/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLocalAdapter,
  createTursoAdapter,
  runMigrations,
  type DatabaseAdapter,
  type TursoClient,
  type TursoStatement,
} from './dbAdapter.js';
import {
  SchemaVerificationError,
  defaultMigrationsFolder,
  verifySchema,
} from './schemaVerification.js';

const migrationsFolder = join(process.cwd(), 'backend', 'drizzle');
const OWNERSHIP_INDEX = 'locations_visitor_id_latitude_longitude_unique';
const TOKEN_INDEX = 'visitors_token_hash_unique';
const LEGACY_INDEX = 'locations_latitude_longitude_unique';

const VISITOR_COLUMN_ROWS = [
  ['id', 'INTEGER', 1, 1],
  ['token_hash', 'TEXT', 1, 0],
  ['created_at', 'TEXT', 1, 0],
  ['last_used_at', 'TEXT', 1, 0],
];

const LOCATION_COLUMN_ROWS = [
  ['id', 'INTEGER', 1, 1],
  ['latitude', 'REAL', 1, 0],
  ['longitude', 'REAL', 1, 0],
  ['created_at', 'TEXT', 1, 0],
  ['condition', 'TEXT', 0, 0],
  ['observed_at', 'TEXT', 0, 0],
  ['source', 'TEXT', 0, 0],
  ['area', 'TEXT', 0, 0],
  ['valid_period_text', 'TEXT', 0, 0],
  ['temperature_c', 'REAL', 0, 0],
  ['humidity_percent', 'REAL', 0, 0],
  ['rainfall_mm', 'REAL', 0, 0],
  ['wind_speed_knots', 'REAL', 0, 0],
  ['wind_direction_degrees', 'REAL', 0, 0],
  ['forecast_low_c', 'REAL', 0, 0],
  ['forecast_high_c', 'REAL', 0, 0],
  ['uv_index', 'REAL', 0, 0],
  ['psi_twenty_four_hourly', 'REAL', 0, 0],
  ['pm25_one_hourly', 'REAL', 0, 0],
  ['air_quality_region', 'TEXT', 0, 0],
  ['forecast_periods', 'TEXT', 1, 0],
  ['daily_forecast', 'TEXT', 1, 0],
  ['visitor_id', 'INTEGER', 0, 0],
];

interface Journal {
  entries: Array<{ idx: number; when: number; tag: string }>;
}

async function readJournal(): Promise<Journal> {
  return JSON.parse(
    await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
  ) as Journal;
}

describe('verifySchema', () => {
  let tempDir: string;
  const adapters: DatabaseAdapter[] = [];

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-schema-verification-test-'));
  });

  afterEach(async () => {
    for (const adapter of adapters.splice(0)) {
      await adapter.close();
    }
    await rm(tempDir, { recursive: true, force: true });
  });

  function openAdapter(databaseName: string): DatabaseAdapter {
    const adapter = createLocalAdapter(join(tempDir, databaseName));
    adapters.push(adapter);
    return adapter;
  }

  async function captureVerificationError(
    adapter: DatabaseAdapter,
    folder: string = migrationsFolder,
  ): Promise<string> {
    const error = await verifySchema(adapter, folder).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(SchemaVerificationError);
    const message = (error as Error).message;
    expect(message).toMatch(/Database schema verification failed/);
    expect(message).toMatch(/node backend\/dist\/migrate\.js --hosted/);
    expect(message).toMatch(/node backend\/dist\/migrate\.js \(configured database\)/);
    expect(message).toMatch(/npm run db:migrate:hosted/);
    expect(message).toMatch(/npm run db:migrate\./);
    return message;
  }

  it('accepts a database migrated with the bundled migrations', async () => {
    const adapter = openAdapter('migrated.db');
    await runMigrations(adapter, migrationsFolder);

    await expect(verifySchema(adapter, migrationsFolder)).resolves.toBeUndefined();
  });

  it('resolves the bundled migrations folder relative to the module, not process.cwd()', async () => {
    const originalCwd = process.cwd();
    const elsewhere = join(tempDir, 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    try {
      process.chdir(elsewhere);
      const folder = defaultMigrationsFolder();
      expect(folder).toBe(join(originalCwd, 'backend', 'drizzle'));
      expect(existsSync(join(folder, 'meta', '_journal.json'))).toBe(true);
    } finally {
      process.chdir(originalCwd);
    }
  });

  it('accepts migration hashes recorded from LF files when verifying a CRLF checkout and vice versa', async () => {
    const lfFolder = await writeLineEndingMigrationFolder(tempDir, migrationsFolder, 'lf');
    const crlfFolder = await writeLineEndingMigrationFolder(tempDir, migrationsFolder, 'crlf');
    const [firstEntry] = (await readJournal()).entries;
    if (!firstEntry) {
      throw new Error('Expected a bundled migration');
    }

    const lfSql = await readFile(join(lfFolder, `${firstEntry.tag}.sql`), 'utf8');
    const crlfSql = await readFile(join(crlfFolder, `${firstEntry.tag}.sql`), 'utf8');
    expect(lfSql).not.toContain('\r\n');
    expect(crlfSql).toContain('\r\n');

    const lfApplied = openAdapter('applied-lf.db');
    await runMigrations(lfApplied, lfFolder);
    await expect(verifySchema(lfApplied, crlfFolder)).resolves.toBeUndefined();

    const crlfApplied = openAdapter('applied-crlf.db');
    await runMigrations(crlfApplied, crlfFolder);
    await expect(verifySchema(crlfApplied, lfFolder)).resolves.toBeUndefined();

    const storedHashes = await Promise.all(
      [lfApplied, crlfApplied].map(async (adapter) => {
        const rows = await adapter.query(
          'SELECT hash FROM __drizzle_migrations WHERE created_at = ?',
          [firstEntry.when],
          'all',
        );
        return (rows.rows[0] as unknown[] | undefined)?.[0];
      }),
    );
    expect(storedHashes[0]).toEqual(expect.any(String));
    expect(storedHashes[1]).toEqual(expect.any(String));
    expect(storedHashes[0]).not.toBe(storedHashes[1]);
  });

  it('rejects truly modified migration content despite line-ending normalization', async () => {
    const adapter = openAdapter('modified-content.db');
    await runMigrations(adapter, migrationsFolder);
    const journal = await readJournal();
    const [firstEntry] = journal.entries;
    if (!firstEntry) {
      throw new Error('Expected a bundled migration');
    }

    const modifiedFolder = join(tempDir, 'modified-drizzle');
    await mkdir(join(modifiedFolder, 'meta'), { recursive: true });
    await writeFile(
      join(modifiedFolder, 'meta', '_journal.json'),
      await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
    );
    for (const entry of journal.entries) {
      let sql = await readFile(join(migrationsFolder, `${entry.tag}.sql`), 'utf8');
      if (entry.tag === firstEntry.tag) {
        sql = `${sql}\n-- modified migration content\n`;
      }
      await writeFile(join(modifiedFolder, `${entry.tag}.sql`), sql);
    }

    const message = await captureVerificationError(adapter, modifiedFolder);
    expect(message).toMatch(
      new RegExp(`applied migration record does not match bundled migration ${firstEntry.tag}`),
    );
  });

  it('rejects an empty database without creating any tables', async () => {
    const adapter = openAdapter('empty.db');

    const message = await captureVerificationError(adapter);

    expect(message).toMatch(/no migration history found \(__drizzle_migrations is missing\)/);
    expect(message).toMatch(/missing table visitors/);
    expect(message).toMatch(/missing table locations/);
    expect(message).not.toContain(tempDir);

    const tables = await adapter.query(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
      [],
      'all',
    );
    expect(tables.rows).toEqual([]);
  });

  it('rejects a pre-change database with pending migrations and missing ownership objects', async () => {
    const adapter = openAdapter('legacy.db');
    const journal = await readJournal();
    const [initialEntry, pendingEntry] = journal.entries;
    if (!initialEntry || !pendingEntry) {
      throw new Error('Expected at least two bundled migrations');
    }
    const legacyMigrationsFolder = await writePartialMigrationFolder(
      tempDir,
      migrationsFolder,
      [initialEntry],
      journal,
    );

    await runMigrations(adapter, legacyMigrationsFolder);
    const message = await captureVerificationError(adapter);

    expect(message).toMatch(new RegExp(`pending migration ${pendingEntry.tag}`));
    expect(message).toMatch(/missing table visitors/);
    expect(message).toMatch(/missing column locations\.visitor_id/);
    expect(message).toMatch(new RegExp(`missing unique index ${OWNERSHIP_INDEX}`));
    expect(message).toMatch(new RegExp(`obsolete global index ${LEGACY_INDEX}`));
    expect(message).not.toMatch(/does not match bundled migration/);
  });

  it('rejects migration history whose hash does not match the bundled migration', async () => {
    const adapter = openAdapter('tampered-hash.db');
    await runMigrations(adapter, migrationsFolder);
    const [initialEntry] = (await readJournal()).entries;
    if (!initialEntry) {
      throw new Error('Expected a bundled migration');
    }

    await adapter.query(
      'UPDATE __drizzle_migrations SET hash = ? WHERE created_at = ?',
      ['tampered-secret-hash', initialEntry.when],
      'run',
    );

    const message = await captureVerificationError(adapter);
    expect(message).toMatch(
      new RegExp(`applied migration record does not match bundled migration ${initialEntry.tag}`),
    );
    expect(message).not.toContain('tampered-secret-hash');
  });

  it('rejects migration history that is not present in the bundled migrations', async () => {
    const adapter = openAdapter('extra-history.db');
    await runMigrations(adapter, migrationsFolder);
    const journal = await readJournal();
    const lastEntry = journal.entries.at(-1);
    if (!lastEntry) {
      throw new Error('Expected a bundled migration');
    }

    await adapter.query(
      'INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)',
      ['extra-secret-hash', lastEntry.when + 1],
      'run',
    );

    const message = await captureVerificationError(adapter);
    expect(message).toMatch(/database has migration history that is not present/);
    expect(message).not.toContain('extra-secret-hash');
  });

  it('rejects missing tables, a missing ownership index, and a surviving global index', async () => {
    const adapter = openAdapter('altered-objects.db');
    await runMigrations(adapter, migrationsFolder);

    await adapter.query(`DROP INDEX ${OWNERSHIP_INDEX}`, [], 'run');
    await adapter.query(
      `CREATE UNIQUE INDEX ${LEGACY_INDEX} ON locations (latitude, longitude)`,
      [],
      'run',
    );
    await adapter.query('DROP TABLE visitors', [], 'run');

    const message = await captureVerificationError(adapter);
    expect(message).toMatch(/missing table visitors/);
    expect(message).toMatch(new RegExp(`missing unique index ${OWNERSHIP_INDEX}`));
    expect(message).toMatch(new RegExp(`obsolete global index ${LEGACY_INDEX}`));
  });

  it('rejects non-unique or wrongly shaped indexes', async () => {
    const adapter = openAdapter('altered-indexes.db');
    await runMigrations(adapter, migrationsFolder);

    await adapter.query(`DROP INDEX ${OWNERSHIP_INDEX}`, [], 'run');
    await adapter.query(
      `CREATE INDEX ${OWNERSHIP_INDEX} ON locations (visitor_id, latitude)`,
      [],
      'run',
    );
    await adapter.query(`DROP INDEX ${TOKEN_INDEX}`, [], 'run');
    await adapter.query(`CREATE INDEX ${TOKEN_INDEX} ON visitors (token_hash)`, [], 'run');

    const message = await captureVerificationError(adapter);
    expect(message).toMatch(new RegExp(`index ${OWNERSHIP_INDEX} is not unique`));
    expect(message).toMatch(
      new RegExp(`index ${OWNERSHIP_INDEX} does not cover the expected columns`),
    );
    expect(message).toMatch(new RegExp(`index ${TOKEN_INDEX} is not unique`));
  });

  it('rejects missing columns and missing table constraints', async () => {
    const bundledSql = await readBundledMigrationSql();
    const missingColumnsSql = bundledSql
      .replace(/^[ \t]*`uv_index` real,[ \t]*\r?\n/m, '')
      .replace(/,\r?\n[ \t]*`last_used_at` text NOT NULL\r?\n\);/, '\n);');
    expect(missingColumnsSql).not.toContain('`uv_index`');
    expect(missingColumnsSql).not.toContain('`last_used_at`');
    const missingFolder = await writeSingleMigrationFolder(
      tempDir,
      'drizzle-missing-columns',
      missingColumnsSql,
    );
    const missingAdapter = openAdapter('missing-columns.db');
    await runMigrations(missingAdapter, missingFolder);
    const missingMessage = await captureVerificationError(missingAdapter, missingFolder);
    expect(missingMessage).toMatch(/missing column locations\.uv_index/);
    expect(missingMessage).toMatch(/missing column visitors\.last_used_at/);

    const missingFkSql = bundledSql.replace(
      '`visitor_id` integer REFERENCES visitors(id)',
      '`visitor_id` integer',
    );
    expect(missingFkSql).not.toContain('REFERENCES visitors(id)');
    const missingFkFolder = await writeSingleMigrationFolder(
      tempDir,
      'drizzle-missing-fk',
      missingFkSql,
    );
    const missingFkAdapter = openAdapter('missing-fk.db');
    await runMigrations(missingFkAdapter, missingFkFolder);
    const missingFkMessage = await captureVerificationError(missingFkAdapter, missingFkFolder);
    expect(missingFkMessage).toMatch(
      /missing or incorrect foreign key locations\.visitor_id -> visitors\.id/,
    );
  });

  it('rejects incorrect column types, nullability, and unexpected columns', async () => {
    const driftedSql = (await readBundledMigrationSql())
      .replace('`temperature_c` real,', '`temperature_c` text,')
      .replace('`last_used_at` text NOT NULL', '`last_used_at` text')
      .replace('`condition` text,', '`condition` text,\n\t`extra_column` text,');
    expect(driftedSql).not.toContain('`temperature_c` real,');
    expect(driftedSql).not.toContain('`last_used_at` text NOT NULL');
    expect(driftedSql).toContain('`extra_column` text,');

    const folder = await writeSingleMigrationFolder(tempDir, 'drizzle-drifted-columns', driftedSql);
    const adapter = openAdapter('drifted-columns.db');
    await runMigrations(adapter, folder);
    const message = await captureVerificationError(adapter, folder);

    expect(message).toMatch(/column locations\.temperature_c has unexpected type/);
    expect(message).toMatch(/column visitors\.last_used_at has unexpected nullability/);
    expect(message).toMatch(/unexpected column locations\.extra_column/);
  });

  it('rejects unreadable or invalid bundled migration metadata safely', async () => {
    const adapter = openAdapter('metadata.db');
    await runMigrations(adapter, migrationsFolder);

    for (const folder of [join(tempDir, 'missing-migrations'), tempDir]) {
      const error = await verifySchema(adapter, folder).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(SchemaVerificationError);
      expect((error as Error).message).toMatch(/bundled migration (journal|metadata)/);
      expect((error as Error).message).toMatch(/node backend\/dist\/migrate\.js --hosted/);
      expect((error as Error).message).not.toContain(tempDir);
    }
  });

  it('verifies schema state through the Turso adapter using positional results', async () => {
    const journal = await readJournal();
    const appliedRows = await Promise.all(
      journal.entries.map(async (entry) => [
        createHash('sha256')
          .update(await readFile(join(migrationsFolder, `${entry.tag}.sql`), 'utf8'), 'utf8')
          .digest('hex'),
        entry.when,
      ]),
    );

    const execute = vi.fn(async ({ sql }: TursoStatement): Promise<ResultSet> => {
      if (sql.includes('FROM __drizzle_migrations')) {
        return makeResultSet(['hash', 'created_at'], appliedRows);
      }
      if (sql.includes("type = 'table'")) {
        return makeResultSet(['name'], [['locations'], ['visitors']]);
      }
      if (sql.includes("pragma_table_info('locations')")) {
        return makeResultSet(['name', 'type', 'notnull', 'pk'], LOCATION_COLUMN_ROWS);
      }
      if (sql.includes("pragma_table_info('visitors')")) {
        return makeResultSet(['name', 'type', 'notnull', 'pk'], VISITOR_COLUMN_ROWS);
      }
      if (sql.includes("pragma_index_list('locations')")) {
        return makeResultSet(['name', 'unique'], [[OWNERSHIP_INDEX, 1]]);
      }
      if (sql.includes("pragma_index_list('visitors')")) {
        return makeResultSet(['name', 'unique'], [[TOKEN_INDEX, 1]]);
      }
      if (sql.includes(`pragma_index_info('${OWNERSHIP_INDEX}')`)) {
        return makeResultSet(['name'], [['visitor_id'], ['latitude'], ['longitude']]);
      }
      if (sql.includes(`pragma_index_info('${TOKEN_INDEX}')`)) {
        return makeResultSet(['name'], [['token_hash']]);
      }
      if (sql.includes("pragma_foreign_key_list('locations')")) {
        return makeResultSet(['table', 'from', 'to'], [['visitors', 'visitor_id', 'id']]);
      }
      if (sql.includes(`name = '${LEGACY_INDEX}'`)) {
        return makeResultSet(['name'], []);
      }
      throw new Error(`Unexpected SQL in fake Turso client: ${sql}`);
    });
    const client: TursoClient = {
      execute,
      batch: vi.fn(async () => []),
      close: vi.fn(),
    };
    const adapter = createTursoAdapter(
      { url: 'libsql://schema-verification.turso.io', authToken: 'fake-secret-token' },
      client,
    );

    await expect(verifySchema(adapter, migrationsFolder)).resolves.toBeUndefined();
    expect(execute).toHaveBeenCalled();
    expect(JSON.stringify(execute.mock.calls)).not.toContain('fake-secret-token');
  });
});

describe('production database initialization', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-production-init-test-'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.resetModules();
    await rm(tempDir, { recursive: true, force: true });
  });

  function stubProductionEnvironment(databasePath: string): void {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DATABASE_PATH', databasePath);
    vi.stubEnv('TURSO_DATABASE_URL', '');
    vi.stubEnv('TURSO_AUTH_TOKEN', '');
    vi.stubEnv('DATABASE_REQUIRE_REMOTE', '');
  }

  it('fails clearly without auto-migrating when the production schema is missing', async () => {
    const databasePath = join(tempDir, 'unmigrated.db');
    stubProductionEnvironment(databasePath);
    vi.resetModules();

    const error = await import('./db.js').then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toMatch(/Database schema verification failed/);
    expect(message).toMatch(/no migration history found \(__drizzle_migrations is missing\)/);
    expect(message).toMatch(/node backend\/dist\/migrate\.js --hosted/);
    expect(message).not.toContain(databasePath);

    const adapter = createLocalAdapter(databasePath);
    try {
      const tables = await adapter.query(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
        [],
        'all',
      );
      expect(tables.rows).toEqual([]);
    } finally {
      await adapter.close();
    }
  });

  it('initializes normally when the production schema is already migrated', async () => {
    const databasePath = join(tempDir, 'migrated.db');
    const setupAdapter = createLocalAdapter(databasePath);
    try {
      await runMigrations(setupAdapter, migrationsFolder);
    } finally {
      await setupAdapter.close();
    }

    stubProductionEnvironment(databasePath);
    vi.resetModules();
    const db = await import('./db.js');
    try {
      await expect(db.listLocations(1)).resolves.toEqual([]);
      await expect(
        db.createVisitor('prod-test-hash', '2026-01-01T00:00:00'),
      ).resolves.toMatchObject({ tokenHash: 'prod-test-hash' });
    } finally {
      await db.closeDatabase();
    }
  });
});

async function writeLineEndingMigrationFolder(
  tempDir: string,
  realMigrationsFolder: string,
  lineEnding: 'lf' | 'crlf',
): Promise<string> {
  const folder = join(tempDir, `drizzle-${lineEnding}`);
  await mkdir(join(folder, 'meta'), { recursive: true });
  const journalPath = join(realMigrationsFolder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as Journal;
  await writeFile(join(folder, 'meta', '_journal.json'), JSON.stringify(journal));
  for (const entry of journal.entries) {
    const lfSql = (await readFile(join(realMigrationsFolder, `${entry.tag}.sql`), 'utf8')).replace(
      /\r\n/g,
      '\n',
    );
    await writeFile(
      join(folder, `${entry.tag}.sql`),
      lineEnding === 'crlf' ? lfSql.replace(/\n/g, '\r\n') : lfSql,
    );
  }
  return folder;
}

async function readBundledMigrationSql(): Promise<string> {
  const journal = await readJournal();
  const contents = await Promise.all(
    journal.entries.map((entry) => readFile(join(migrationsFolder, `${entry.tag}.sql`), 'utf8')),
  );
  return contents.join('\n');
}

async function writeSingleMigrationFolder(
  tempDir: string,
  name: string,
  sql: string,
): Promise<string> {
  const folder = join(tempDir, name);
  await mkdir(join(folder, 'meta'), { recursive: true });
  await writeFile(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({
      version: '7',
      dialect: 'sqlite',
      entries: [
        {
          idx: 0,
          version: '6',
          when: 1700000000000,
          tag: '0000_drifted',
          breakpoints: true,
        },
      ],
    }),
  );
  await writeFile(join(folder, '0000_drifted.sql'), sql);
  return folder;
}

async function writePartialMigrationFolder(
  tempDir: string,
  realMigrationsFolder: string,
  entries: Journal['entries'],
  journal: Journal,
): Promise<string> {
  const partialFolder = join(tempDir, 'partial-drizzle');
  await mkdir(join(partialFolder, 'meta'), { recursive: true });
  await writeFile(
    join(partialFolder, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries }),
  );
  for (const entry of entries) {
    await writeFile(
      join(partialFolder, `${entry.tag}.sql`),
      await readFile(join(realMigrationsFolder, `${entry.tag}.sql`), 'utf8'),
    );
  }
  return partialFolder;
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
