import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createClient, type InValue, type ResultSet, type Row } from '@libsql/client/web';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { migrate } from 'drizzle-orm/sqlite-proxy/migrator';
import type { DatabaseConfig } from './dbConfig.js';

export type QueryMethod = 'run' | 'all' | 'values' | 'get';

export interface QueryResult {
  rows: unknown[];
}

export interface BatchQuery {
  sql: string;
  params: unknown[];
  method: QueryMethod;
}

export interface DatabaseAdapter {
  query(sql: string, params: unknown[], method: QueryMethod): Promise<QueryResult>;
  batch(queries: BatchQuery[]): Promise<QueryResult[]>;
  close(): Promise<void>;
}

export interface TursoStatement {
  sql: string;
  args: InValue[];
}

export interface TursoClient {
  execute(statement: TursoStatement): Promise<ResultSet>;
  batch(statements: TursoStatement[]): Promise<ResultSet[]>;
  close(): void;
}

export interface CreateDatabaseAdapterOptions {
  tursoClient?: TursoClient;
}

export {
  SCHEMA_MIGRATION_HINT,
  SchemaVerificationError,
  defaultMigrationsFolder,
  verifySchema,
} from './schemaVerification.js';

export function createLocalAdapter(databasePath: string): DatabaseAdapter {
  mkdirSync(dirname(databasePath), { recursive: true });
  const sqlite = new DatabaseSync(databasePath);
  sqlite.exec('PRAGMA journal_mode = WAL');

  function executeStatement(sql: string, params: unknown[], method: QueryMethod): QueryResult {
    if (method === 'run' && params.length === 0) {
      sqlite.exec(sql);
      return { rows: [] };
    }

    const statement = sqlite.prepare(sql);
    const bindings = params as never[];
    if (method === 'run') {
      statement.run(...bindings);
      return { rows: [] };
    }
    if (method === 'get') {
      const row = statement.get(...bindings) as Record<string, unknown> | undefined;
      return { rows: row ? Object.values(row) : (undefined as unknown as unknown[]) };
    }
    const rows = statement.all(...bindings) as Record<string, unknown>[];
    return { rows: rows.map((row) => Object.values(row)) };
  }

  async function query(sql: string, params: unknown[], method: QueryMethod): Promise<QueryResult> {
    return executeStatement(sql, params, method);
  }

  async function batch(queries: BatchQuery[]): Promise<QueryResult[]> {
    if (queries.length === 0) {
      return [];
    }

    sqlite.exec('BEGIN');
    try {
      const results = queries.map((item) => executeStatement(item.sql, item.params, item.method));
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      if (sqlite.isTransaction) {
        sqlite.exec('ROLLBACK');
      }
      throw error;
    }
  }

  return {
    query,
    batch,
    close: async () => {
      sqlite.close();
    },
  };
}

export function createTursoAdapter(
  config: { url: string; authToken: string },
  client: TursoClient = createClient({ url: config.url, authToken: config.authToken }),
): DatabaseAdapter {
  async function query(sql: string, params: unknown[], method: QueryMethod): Promise<QueryResult> {
    const result = await client.execute({ sql, args: params as InValue[] });
    return mapResultSet(result, method);
  }

  async function batch(queries: BatchQuery[]): Promise<QueryResult[]> {
    if (queries.length === 0) {
      return [];
    }

    const statements: TursoStatement[] = queries.map((item) => ({
      sql: item.sql,
      args: item.params as InValue[],
    }));
    const results = await client.batch(statements);
    return results.map((result, index) => mapResultSet(result, queries[index].method));
  }

  return {
    query,
    batch,
    close: async () => {
      client.close();
    },
  };
}

export function createDatabaseAdapter(
  config: DatabaseConfig,
  options: CreateDatabaseAdapterOptions = {},
): DatabaseAdapter {
  if (config.kind === 'turso') {
    return createTursoAdapter(config, options.tursoClient);
  }
  return createLocalAdapter(config.path);
}

export async function runMigrations(
  adapter: DatabaseAdapter,
  migrationsFolder: string,
): Promise<void> {
  const db = drizzle(adapter.query, adapter.batch);
  await migrate(
    db,
    async (migrationQueries) => {
      const statements: BatchQuery[] = [];
      for (const query of migrationQueries) {
        const trimmed = query.trim();
        if (trimmed) {
          statements.push({ sql: trimmed, params: [], method: 'run' });
        }
      }
      if (statements.length === 0) {
        return;
      }
      await adapter.batch(statements);
    },
    { migrationsFolder },
  );
}

function mapResultSet(result: ResultSet, method: QueryMethod): QueryResult {
  if (method === 'run') {
    return { rows: [] };
  }

  const rows = result.rows.map((row) => rowValues(result.columns, row));
  if (method === 'get') {
    return { rows: rows[0] ?? (undefined as unknown as unknown[]) };
  }
  return { rows };
}

function rowValues(columns: string[], row: Row): unknown[] {
  return columns.map((_column, index) => row[index]);
}
