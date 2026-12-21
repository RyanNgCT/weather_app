import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseAdapter } from './dbAdapter.js';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_TABLE = '__drizzle_migrations';
const LOCATIONS_TABLE = 'locations';
const VISITORS_TABLE = 'visitors';
const LOCATIONS_OWNERSHIP_INDEX = 'locations_visitor_id_latitude_longitude_unique';
const VISITORS_TOKEN_INDEX = 'visitors_token_hash_unique';
const LEGACY_LOCATIONS_INDEX = 'locations_latitude_longitude_unique';
const EXPECTED_LOCATIONS_INDEX_COLUMNS = ['visitor_id', 'latitude', 'longitude'];
const EXPECTED_VISITORS_INDEX_COLUMNS = ['token_hash'];

type ColumnType = 'INTEGER' | 'REAL' | 'TEXT';

interface ExpectedColumn {
  name: string;
  type: ColumnType;
  notNull: 0 | 1;
  pk: 0 | 1;
}

const EXPECTED_VISITORS_COLUMNS: ExpectedColumn[] = [
  { name: 'id', type: 'INTEGER', notNull: 1, pk: 1 },
  { name: 'token_hash', type: 'TEXT', notNull: 1, pk: 0 },
  { name: 'created_at', type: 'TEXT', notNull: 1, pk: 0 },
  { name: 'last_used_at', type: 'TEXT', notNull: 1, pk: 0 },
];

const EXPECTED_LOCATIONS_COLUMNS: ExpectedColumn[] = [
  { name: 'id', type: 'INTEGER', notNull: 1, pk: 1 },
  { name: 'latitude', type: 'REAL', notNull: 1, pk: 0 },
  { name: 'longitude', type: 'REAL', notNull: 1, pk: 0 },
  { name: 'created_at', type: 'TEXT', notNull: 1, pk: 0 },
  { name: 'condition', type: 'TEXT', notNull: 0, pk: 0 },
  { name: 'observed_at', type: 'TEXT', notNull: 0, pk: 0 },
  { name: 'source', type: 'TEXT', notNull: 0, pk: 0 },
  { name: 'area', type: 'TEXT', notNull: 0, pk: 0 },
  { name: 'valid_period_text', type: 'TEXT', notNull: 0, pk: 0 },
  { name: 'temperature_c', type: 'REAL', notNull: 0, pk: 0 },
  { name: 'humidity_percent', type: 'REAL', notNull: 0, pk: 0 },
  { name: 'rainfall_mm', type: 'REAL', notNull: 0, pk: 0 },
  { name: 'wind_speed_knots', type: 'REAL', notNull: 0, pk: 0 },
  { name: 'wind_direction_degrees', type: 'REAL', notNull: 0, pk: 0 },
  { name: 'forecast_low_c', type: 'REAL', notNull: 0, pk: 0 },
  { name: 'forecast_high_c', type: 'REAL', notNull: 0, pk: 0 },
  { name: 'uv_index', type: 'REAL', notNull: 0, pk: 0 },
  { name: 'psi_twenty_four_hourly', type: 'REAL', notNull: 0, pk: 0 },
  { name: 'pm25_one_hourly', type: 'REAL', notNull: 0, pk: 0 },
  { name: 'air_quality_region', type: 'TEXT', notNull: 0, pk: 0 },
  { name: 'forecast_periods', type: 'TEXT', notNull: 1, pk: 0 },
  { name: 'daily_forecast', type: 'TEXT', notNull: 1, pk: 0 },
  { name: 'visitor_id', type: 'INTEGER', notNull: 0, pk: 0 },
];

export const SCHEMA_MIGRATION_HINT =
  'Run the explicit migration command before deploying or starting the production server: ' +
  'in a container or CI use node backend/dist/migrate.js --hosted (Turso) or ' +
  'node backend/dist/migrate.js (configured database); in a development checkout use ' +
  'npm run db:migrate:hosted or npm run db:migrate.';

export class SchemaVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchemaVerificationError';
  }
}

/** Resolves backend/drizzle relative to this module, so it works from src/ and dist/ in any cwd. */
export function defaultMigrationsFolder(): string {
  return resolve(MODULE_DIR, '..', 'drizzle');
}

interface ExpectedMigration {
  tag: string;
  folderMillis: number;
  /** SHA-256 hashes of the raw file, LF-normalized content, and CRLF-normalized content. */
  hashes: string[];
}

interface AppliedMigration {
  hash: string;
  createdAt: number;
}

interface IndexInfo {
  name: string;
  unique: number;
}

interface TableColumn {
  name: string;
  type: string;
  notNull: number;
  pk: number;
}

interface ForeignKeyInfo {
  table: string;
  from: string;
  to: string;
}

/**
 * Verifies that the database has applied every bundled Drizzle migration and
 * contains the expected visitor-ownership schema objects. Read-only: never
 * applies migrations or modifies data. Works through the selected adapter for
 * both local SQLite and Turso. Error messages never include connection
 * details, credentials, or migration hashes.
 */
export async function verifySchema(
  adapter: DatabaseAdapter,
  migrationsFolder: string,
): Promise<void> {
  let expectedMigrations: ExpectedMigration[];
  try {
    expectedMigrations = readExpectedMigrations(migrationsFolder);
  } catch (error) {
    if (error instanceof SchemaVerificationError) {
      throw error;
    }
    throw verificationError('bundled migration metadata could not be read');
  }

  let reasons: string[];
  try {
    reasons = [
      ...(await checkMigrationState(adapter, expectedMigrations)),
      ...(await checkSchemaObjects(adapter)),
    ];
  } catch {
    throw new SchemaVerificationError(
      withHint(
        'Database schema verification failed: unable to inspect the database schema ' +
          '(it may be unreachable or unmigrated)',
      ),
    );
  }

  if (reasons.length > 0) {
    throw verificationError(reasons.join('; '));
  }
}

function readExpectedMigrations(migrationsFolder: string): ExpectedMigration[] {
  const journalPath = resolve(migrationsFolder, 'meta', '_journal.json');
  let journal: unknown;
  try {
    journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  } catch {
    throw verificationError('bundled migration journal could not be read');
  }

  if (!isJournal(journal)) {
    throw verificationError('bundled migration metadata is invalid');
  }

  return journal.entries.map((entry) => {
    let sql: Buffer;
    try {
      sql = readFileSync(resolve(migrationsFolder, `${entry.tag}.sql`));
    } catch {
      throw verificationError(`bundled migration file for ${entry.tag} could not be read`);
    }
    return {
      tag: entry.tag,
      folderMillis: entry.when,
      hashes: computeMigrationHashes(sql),
    };
  });
}

/**
 * Drizzle records the SHA-256 of the raw file bytes it read on the machine that
 * applied the migration. Windows checkouts with CRLF and Linux checkouts with
 * LF therefore record different hashes for the same committed migration, so
 * verification accepts the raw, LF-normalized, and CRLF-normalized content.
 */
function computeMigrationHashes(content: Buffer): string[] {
  const text = content.toString('utf8');
  const lf = text.replace(/\r\n/g, '\n');
  const crlf = lf.replace(/\n/g, '\r\n');
  return [
    ...new Set([
      sha256(content),
      sha256(Buffer.from(lf, 'utf8')),
      sha256(Buffer.from(crlf, 'utf8')),
    ]),
  ];
}

function sha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

function isJournal(value: unknown): value is { entries: Array<{ tag: string; when: number }> } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entries = (value as { entries?: unknown }).entries;
  if (!Array.isArray(entries) || entries.length === 0) {
    return false;
  }
  return entries.every((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) {
      return false;
    }
    const { tag, when } = entry as { tag?: unknown; when?: unknown };
    return (
      typeof tag === 'string' && tag.length > 0 && typeof when === 'number' && Number.isFinite(when)
    );
  });
}

async function checkMigrationState(
  adapter: DatabaseAdapter,
  expectedMigrations: ExpectedMigration[],
): Promise<string[]> {
  let appliedRows: unknown[];
  try {
    const result = await adapter.query(
      `SELECT hash, created_at FROM ${MIGRATIONS_TABLE} ORDER BY created_at ASC, id ASC`,
      [],
      'all',
    );
    appliedRows = result.rows;
  } catch (error) {
    if (isMissingTableError(error)) {
      return [`no migration history found (${MIGRATIONS_TABLE} is missing)`];
    }
    throw error;
  }

  const applied: AppliedMigration[] = appliedRows.map((row) => {
    const values = Array.isArray(row) ? row : [];
    return {
      hash: typeof values[0] === 'string' ? values[0] : '',
      createdAt: Number(values[1]),
    };
  });

  const reasons: string[] = [];
  if (applied.length === 0) {
    reasons.push('database has no applied migrations');
  }

  expectedMigrations.forEach((migration, index) => {
    const row = applied[index];
    if (!row) {
      reasons.push(`pending migration ${migration.tag}`);
      return;
    }
    if (row.createdAt !== migration.folderMillis || !migration.hashes.includes(row.hash)) {
      reasons.push(`applied migration record does not match bundled migration ${migration.tag}`);
    }
  });

  if (applied.length > expectedMigrations.length) {
    reasons.push('database has migration history that is not present in the bundled migrations');
  }

  return reasons;
}

async function checkSchemaObjects(adapter: DatabaseAdapter): Promise<string[]> {
  const reasons: string[] = [];

  const tableRows = (
    await adapter.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('locations', 'visitors')",
      [],
      'all',
    )
  ).rows;
  const tables = new Set(tableRows.map(readFirstValue));
  if (!tables.has(VISITORS_TABLE)) {
    reasons.push(`missing table ${VISITORS_TABLE}`);
  }
  if (!tables.has(LOCATIONS_TABLE)) {
    reasons.push(`missing table ${LOCATIONS_TABLE}`);
  }

  if (tables.has(LOCATIONS_TABLE)) {
    const columns = await readTableColumns(adapter, LOCATIONS_TABLE);
    reasons.push(...checkTableColumns(LOCATIONS_TABLE, columns, EXPECTED_LOCATIONS_COLUMNS));

    const locationIndexes = await readIndexes(adapter, LOCATIONS_TABLE);
    const ownershipIndex = locationIndexes.find(
      (index) => index.name === LOCATIONS_OWNERSHIP_INDEX,
    );
    if (!ownershipIndex) {
      reasons.push(`missing unique index ${LOCATIONS_OWNERSHIP_INDEX}`);
    } else {
      if (ownershipIndex.unique !== 1) {
        reasons.push(`index ${LOCATIONS_OWNERSHIP_INDEX} is not unique`);
      }
      const indexColumns = await readIndexColumns(adapter, LOCATIONS_OWNERSHIP_INDEX);
      if (!arraysEqual(indexColumns, EXPECTED_LOCATIONS_INDEX_COLUMNS)) {
        reasons.push(`index ${LOCATIONS_OWNERSHIP_INDEX} does not cover the expected columns`);
      }
    }

    const legacyIndexRows = (
      await adapter.query(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND name = '${LEGACY_LOCATIONS_INDEX}'`,
        [],
        'all',
      )
    ).rows;
    if (legacyIndexRows.length > 0) {
      reasons.push(`obsolete global index ${LEGACY_LOCATIONS_INDEX} is still present`);
    }

    const foreignKeys = await readForeignKeys(adapter, LOCATIONS_TABLE);
    const hasExpectedForeignKey = foreignKeys.some(
      (foreignKey) =>
        foreignKey.table === VISITORS_TABLE &&
        foreignKey.from === 'visitor_id' &&
        foreignKey.to === 'id',
    );
    if (!hasExpectedForeignKey) {
      reasons.push('missing or incorrect foreign key locations.visitor_id -> visitors.id');
    }
  }

  if (tables.has(VISITORS_TABLE)) {
    const columns = await readTableColumns(adapter, VISITORS_TABLE);
    reasons.push(...checkTableColumns(VISITORS_TABLE, columns, EXPECTED_VISITORS_COLUMNS));

    const visitorIndexes = await readIndexes(adapter, VISITORS_TABLE);
    const tokenIndex = visitorIndexes.find((index) => index.name === VISITORS_TOKEN_INDEX);
    if (!tokenIndex) {
      reasons.push(`missing unique index ${VISITORS_TOKEN_INDEX}`);
    } else {
      if (tokenIndex.unique !== 1) {
        reasons.push(`index ${VISITORS_TOKEN_INDEX} is not unique`);
      }
      const indexColumns = await readIndexColumns(adapter, VISITORS_TOKEN_INDEX);
      if (!arraysEqual(indexColumns, EXPECTED_VISITORS_INDEX_COLUMNS)) {
        reasons.push(`index ${VISITORS_TOKEN_INDEX} does not cover the expected columns`);
      }
    }
  }

  return reasons;
}

async function readTableColumns(
  adapter: DatabaseAdapter,
  table: typeof LOCATIONS_TABLE | typeof VISITORS_TABLE,
): Promise<TableColumn[]> {
  const rows = (
    await adapter.query(
      `SELECT name, type, "notnull", pk FROM pragma_table_info('${table}') ORDER BY cid`,
      [],
      'all',
    )
  ).rows;
  return rows.map((row) => {
    const values = Array.isArray(row) ? row : [];
    return {
      name: String(values[0] ?? ''),
      type: String(values[1] ?? '').toUpperCase(),
      notNull: Number(values[2] ?? 0),
      pk: Number(values[3] ?? 0),
    };
  });
}

function checkTableColumns(
  table: string,
  actual: TableColumn[],
  expected: ExpectedColumn[],
): string[] {
  const reasons: string[] = [];
  const actualByName = new Map(actual.map((column) => [column.name, column]));
  const expectedNames = new Set(expected.map((column) => column.name));

  for (const column of expected) {
    const found = actualByName.get(column.name);
    if (!found) {
      reasons.push(`missing column ${table}.${column.name}`);
      continue;
    }
    if (found.type !== column.type) {
      reasons.push(`column ${table}.${column.name} has unexpected type`);
    }
    if (found.notNull !== column.notNull) {
      reasons.push(`column ${table}.${column.name} has unexpected nullability`);
    }
    if (found.pk !== column.pk) {
      reasons.push(`column ${table}.${column.name} has unexpected primary key definition`);
    }
  }

  for (const column of actual) {
    if (!expectedNames.has(column.name)) {
      reasons.push(`unexpected column ${table}.${column.name}`);
    }
  }

  return reasons;
}

async function readForeignKeys(
  adapter: DatabaseAdapter,
  table: typeof LOCATIONS_TABLE,
): Promise<ForeignKeyInfo[]> {
  const rows = (
    await adapter.query(
      `SELECT "table", "from", "to" FROM pragma_foreign_key_list('${table}') ORDER BY id, seq`,
      [],
      'all',
    )
  ).rows;
  return rows.map((row) => {
    const values = Array.isArray(row) ? row : [];
    return {
      table: String(values[0] ?? ''),
      from: String(values[1] ?? ''),
      to: String(values[2] ?? ''),
    };
  });
}

async function readIndexes(
  adapter: DatabaseAdapter,
  table: typeof LOCATIONS_TABLE | typeof VISITORS_TABLE,
): Promise<IndexInfo[]> {
  const rows = (
    await adapter.query(`SELECT name, "unique" FROM pragma_index_list('${table}')`, [], 'all')
  ).rows;
  return rows.map((row) => {
    const values = Array.isArray(row) ? row : [];
    return {
      name: String(values[0] ?? ''),
      unique: Number(values[1] ?? 0),
    };
  });
}

async function readIndexColumns(
  adapter: DatabaseAdapter,
  indexName: typeof LOCATIONS_OWNERSHIP_INDEX | typeof VISITORS_TOKEN_INDEX,
): Promise<string[]> {
  const rows = (
    await adapter.query(
      `SELECT name FROM pragma_index_info('${indexName}') ORDER BY seqno`,
      [],
      'all',
    )
  ).rows;
  return rows.map(readFirstValue);
}

function readFirstValue(row: unknown): string {
  const values = Array.isArray(row) ? row : [row];
  return String(values[0] ?? '');
}

function arraysEqual(actual: string[], expected: string[]): boolean {
  return (
    actual.length === expected.length && actual.every((value, index) => value === expected[index])
  );
}

function isMissingTableError(error: unknown): boolean {
  return error instanceof Error && /no such table/i.test(error.message);
}

function verificationError(reason: string): SchemaVerificationError {
  return new SchemaVerificationError(withHint(`Database schema verification failed: ${reason}.`));
}

function withHint(message: string): string {
  return `${message} ${SCHEMA_MIGRATION_HINT}`;
}
