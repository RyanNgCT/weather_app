/**
 * Explicit database migration command.
 *
 * Usage:
 *   npm run db:migrate           # migrate the database selected by resolveDatabaseConfig
 *                                # (local SQLite by default; Turso when both Turso variables are set)
 *   npm run db:migrate:hosted    # require Turso configuration; never falls back to local SQLite
 *   node backend/dist/migrate.js           # compiled form (any cwd), local/Turso by configuration
 *   node backend/dist/migrate.js --hosted  # compiled form for containers and CI, requires Turso
 *
 * Loads .env like the backend server, applies the bundled Drizzle migrations in
 * backend/drizzle (resolved relative to the compiled module) through the
 * selected adapter, and always closes the adapter. Prints only a safe status
 * line (never the database URL, auth token, or migration hashes) and exits
 * with a non-zero code on failure.
 */
import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { createDatabaseAdapter, runMigrations, type DatabaseAdapter } from './dbAdapter.js';
import { DatabaseConfigError, resolveDatabaseConfig, type DatabaseConfig } from './dbConfig.js';
import { defaultMigrationsFolder } from './schemaVerification.js';

export class MigrationCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationCliError';
  }
}

export interface MigrateArgs {
  hosted: boolean;
}

export interface MigrateResult {
  target: DatabaseConfig['kind'];
}

export interface MigrateCliOptions {
  env?: Record<string, string | undefined>;
  args?: string[];
  cwd?: string;
  migrationsFolder?: string;
  createAdapter?: (config: DatabaseConfig) => DatabaseAdapter;
  log?: (line: string) => void;
  errorLog?: (line: string) => void;
}

export function parseMigrateArgs(args: string[]): MigrateArgs {
  let hosted = false;
  for (const arg of args) {
    if (arg === '--hosted') {
      hosted = true;
      continue;
    }
    throw new MigrationCliError('Unsupported migration argument. Supported arguments: --hosted.');
  }
  return { hosted };
}

/**
 * Resolves the explicitly configured database, applies migrations through the
 * selected adapter, and closes the adapter in a finally block.
 */
export async function migrateDatabase(options: MigrateCliOptions = {}): Promise<MigrateResult> {
  const env = options.env ?? process.env;
  const args = options.args ?? process.argv.slice(2);
  const { hosted } = parseMigrateArgs(args);
  const config = resolveDatabaseConfig(env, { requireRemote: hosted, cwd: options.cwd });
  const migrationsFolder = options.migrationsFolder ?? defaultMigrationsFolder();
  const createAdapter = options.createAdapter ?? createDatabaseAdapter;
  const adapter = createAdapter(config);
  try {
    await runMigrations(adapter, migrationsFolder);
  } finally {
    await adapter.close();
  }
  return { target: config.kind };
}

/**
 * Testable CLI entry point. Logs only safe status/error lines and returns the
 * process exit code (0 on success, 1 on failure).
 */
export async function runMigrateCli(options: MigrateCliOptions = {}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const errorLog = options.errorLog ?? ((line: string) => console.error(line));
  try {
    const { target } = await migrateDatabase(options);
    log(`Database migrations applied successfully (target: ${target}).`);
    return 0;
  } catch (error) {
    errorLog(describeMigrationError(error));
    return 1;
  }
}

function describeMigrationError(error: unknown): string {
  if (error instanceof DatabaseConfigError) {
    return `Database migration configuration error: ${error.message}`;
  }
  if (error instanceof MigrationCliError) {
    return `Database migration failed: ${error.message}`;
  }
  const name = error instanceof Error ? error.name : 'UnknownError';
  return (
    `Database migration failed unexpectedly (${name}). ` +
    'Check database connectivity and configuration, then retry.'
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runMigrateCli();
}
