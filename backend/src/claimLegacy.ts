/**
 * Explicitly claims legacy, unowned saved locations (`locations.visitor_id IS NULL`)
 * for one existing visitor. Legacy rows are never assigned automatically.
 *
 * Usage (runs against the database selected by resolveDatabaseConfig):
 *   npm run db:claim-legacy -- --visitor-id 3 --location-ids 1,2
 *   npm run db:claim-legacy -- --visitor-id 3 --location-ids 1,2 --dry-run
 *   WEATHER_VISITOR_TOKEN=<session-token> npm run db:claim-legacy -- --location-ids 1,2
 *   npm run db:claim-legacy -- --hosted --visitor-id 3 --location-ids 1,2
 *   node backend/dist/claimLegacy.js --hosted --visitor-id 3 --location-ids 1,2
 *
 * In a runtime container without dev dependencies, use the compiled command
 * (node backend/dist/claimLegacy.js ...). The schema must already be migrated:
 * run node backend/dist/migrate.js --hosted (container/CI) or
 * npm run db:migrate in a development checkout first.
 *
 * Options:
 *   --visitor-id <id>      Existing visitors.id that will own the claimed rows.
 *   --location-ids <list>  Comma-separated location ids; repeatable. Only these ids
 *                          are considered. --location-id <id> is also accepted.
 *   --dry-run              Report what would be claimed without changing the database.
 *   --hosted               Require Turso configuration; never falls back to local SQLite.
 *
 * The target visitor may instead be selected with WEATHER_VISITOR_TOKEN, which
 * is hashed with SHA-256 exactly like visitors.ts (`hashSessionToken`). Tokens
 * and hashes are never printed. Rows that already have an owner are skipped,
 * missing ids are reported, and any unique-coordinate conflict with the target
 * visitor's existing locations rolls back the whole claim.
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createDatabaseAdapter, type DatabaseAdapter, type QueryResult } from './dbAdapter.js';
import { DatabaseConfigError, resolveDatabaseConfig, type DatabaseConfig } from './dbConfig.js';
import {
  SchemaVerificationError,
  defaultMigrationsFolder,
  verifySchema,
} from './schemaVerification.js';

export const VISITOR_TOKEN_ENV = 'WEATHER_VISITOR_TOKEN';

// Keep token validation and hashing consistent with visitors.ts. They are
// duplicated here because importing visitors.ts initializes db.ts as a side effect.
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SESSION_TOKEN_BYTES = 32;

export class LegacyClaimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LegacyClaimError';
  }
}

export interface ClaimLegacyOptions {
  locationIds: number[];
  visitorId?: number;
  visitorToken?: string;
  dryRun?: boolean;
}

export interface ClaimLegacyResult {
  targetVisitorId: number;
  dryRun: boolean;
  /** Claimed ids; in a dry run, the legacy ids that would be claimed. */
  claimedIds: number[];
  missingIds: number[];
  skippedIds: number[];
}

export interface ClaimLegacyArgs {
  visitorId?: number;
  locationIds: number[];
  dryRun: boolean;
  hosted: boolean;
}

export interface ClaimLegacyCliOptions {
  env?: Record<string, string | undefined>;
  args?: string[];
  cwd?: string;
  migrationsFolder?: string;
  createAdapter?: (config: DatabaseConfig) => DatabaseAdapter;
  log?: (line: string) => void;
  errorLog?: (line: string) => void;
}

export function parseClaimLegacyArgs(args: string[]): ClaimLegacyArgs {
  let visitorId: number | undefined;
  const locationIds = new Set<number>();
  let dryRun = false;
  let hosted = false;
  let hasLocationIds = false;

  const nextValue = (index: number, flag: string): [string, number] => {
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new LegacyClaimError(`Missing value for ${flag}.`);
    }
    return [value, index + 1];
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--hosted') {
      hosted = true;
      continue;
    }
    if (arg === '--visitor-id') {
      if (visitorId !== undefined) {
        throw new LegacyClaimError('--visitor-id may only be specified once.');
      }
      const [value, nextIndex] = nextValue(index, '--visitor-id');
      index = nextIndex;
      visitorId = parsePositiveInteger(value, '--visitor-id');
      continue;
    }
    if (arg === '--location-ids' || arg === '--location-id') {
      const [value, nextIndex] = nextValue(index, arg);
      index = nextIndex;
      hasLocationIds = true;
      const parts = arg === '--location-ids' ? value.split(',') : [value];
      for (const part of parts) {
        locationIds.add(parsePositiveInteger(part, arg));
      }
      continue;
    }
    throw new LegacyClaimError(
      'Unsupported argument. Supported arguments: --visitor-id <id>, --location-ids <id,...>, ' +
        '--location-id <id>, --dry-run, --hosted.',
    );
  }

  if (!hasLocationIds || locationIds.size === 0) {
    throw new LegacyClaimError(
      'At least one explicit location id is required (--location-ids <id,...> or --location-id <id>).',
    );
  }

  return {
    visitorId,
    locationIds: [...locationIds].sort((a, b) => a - b),
    dryRun,
    hosted,
  };
}

/**
 * Claims only the explicitly listed legacy rows (`visitor_id IS NULL`) for an
 * explicit existing visitor. The update runs as one transactional batch and
 * returns the claimed, missing, and skipped (already owned) ids.
 */
export async function claimLegacyLocations(
  adapter: DatabaseAdapter,
  options: ClaimLegacyOptions,
): Promise<ClaimLegacyResult> {
  const locationIds = normalizeLocationIds(options.locationIds);
  const dryRun = options.dryRun === true;
  const visitorToken = readEnvValue(options.visitorToken);

  let targetVisitorId: number;
  if (options.visitorId !== undefined) {
    if (visitorToken !== undefined) {
      throw new LegacyClaimError(
        'Provide either an explicit visitor id or a visitor token, not both.',
      );
    }
    targetVisitorId = validatePositiveInteger(options.visitorId, 'Visitor id');
    await ensureVisitorExists(adapter, targetVisitorId);
  } else if (visitorToken !== undefined) {
    targetVisitorId = await findVisitorIdByToken(adapter, visitorToken);
  } else {
    throw new LegacyClaimError(
      'An explicit target visitor is required; provide a visitor id or a visitor token.',
    );
  }

  const placeholders = locationIds.map(() => '?').join(', ');
  const rows = (
    await adapter.query(
      `SELECT id, visitor_id FROM locations WHERE id IN (${placeholders}) ORDER BY id`,
      locationIds,
      'all',
    )
  ).rows;

  const legacyIds: number[] = [];
  const skippedIds: number[] = [];
  const foundIds = new Set<number>();
  for (const row of rows) {
    const values = Array.isArray(row) ? row : [row];
    const id = Number(values[0]);
    if (!Number.isSafeInteger(id)) {
      continue;
    }
    foundIds.add(id);
    if (values[1] === null || values[1] === undefined) {
      legacyIds.push(id);
    } else {
      skippedIds.push(id);
    }
  }

  const missingIds = locationIds.filter((id) => !foundIds.has(id));
  legacyIds.sort((a, b) => a - b);
  skippedIds.sort((a, b) => a - b);

  if (dryRun || legacyIds.length === 0) {
    return {
      targetVisitorId,
      dryRun,
      claimedIds: dryRun ? legacyIds : [],
      missingIds,
      skippedIds,
    };
  }

  const updatePlaceholders = legacyIds.map(() => '?').join(', ');
  let updatedIds: number[];
  try {
    const [result] = await adapter.batch([
      {
        sql:
          `UPDATE locations SET visitor_id = ? WHERE visitor_id IS NULL AND id IN (${updatePlaceholders}) ` +
          'RETURNING id',
        params: [targetVisitorId, ...legacyIds],
        method: 'all',
      },
    ]);
    updatedIds = extractIds(result);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new LegacyClaimError(
        'Claiming the requested legacy locations would conflict with coordinates already saved ' +
          'by the target visitor. No locations were claimed.',
      );
    }
    throw new LegacyClaimError(
      'Claiming the requested legacy locations failed. No locations were claimed.',
    );
  }

  return {
    targetVisitorId,
    dryRun: false,
    claimedIds: updatedIds,
    missingIds,
    skippedIds,
  };
}

/**
 * Testable CLI entry point. Logs only safe status/error lines and returns the
 * process exit code (0 on success, 1 on failure).
 */
export async function runClaimLegacyCli(options: ClaimLegacyCliOptions = {}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const errorLog = options.errorLog ?? ((line: string) => console.error(line));
  try {
    const result = await executeClaimLegacyCli(options);
    log(formatClaimSummary(result));
    return 0;
  } catch (error) {
    errorLog(describeClaimError(error));
    return 1;
  }
}

async function executeClaimLegacyCli(options: ClaimLegacyCliOptions): Promise<ClaimLegacyResult> {
  const env = options.env ?? process.env;
  const parsed = parseClaimLegacyArgs(options.args ?? process.argv.slice(2));
  const visitorToken = readEnvValue(env[VISITOR_TOKEN_ENV]);

  if (parsed.visitorId !== undefined && visitorToken !== undefined) {
    throw new LegacyClaimError('Provide either --visitor-id or WEATHER_VISITOR_TOKEN, not both.');
  }
  if (parsed.visitorId === undefined && visitorToken === undefined) {
    throw new LegacyClaimError(
      'An explicit target visitor is required; provide --visitor-id <id> or set ' +
        `${VISITOR_TOKEN_ENV}.`,
    );
  }

  const config = resolveDatabaseConfig(env, {
    requireRemote: parsed.hosted,
    cwd: options.cwd,
  });
  const migrationsFolder = options.migrationsFolder ?? defaultMigrationsFolder();
  const createAdapter = options.createAdapter ?? createDatabaseAdapter;
  const adapter = createAdapter(config);
  try {
    await verifySchema(adapter, migrationsFolder);
    return await claimLegacyLocations(adapter, {
      locationIds: parsed.locationIds,
      visitorId: parsed.visitorId,
      visitorToken,
      dryRun: parsed.dryRun,
    });
  } finally {
    await adapter.close();
  }
}

async function ensureVisitorExists(adapter: DatabaseAdapter, visitorId: number): Promise<void> {
  const result = await adapter.query('SELECT id FROM visitors WHERE id = ?', [visitorId], 'get');
  const foundId = Array.isArray(result.rows) ? Number(result.rows[0]) : Number.NaN;
  if (foundId !== visitorId) {
    throw new LegacyClaimError('Target visitor was not found; no locations were claimed.');
  }
}

async function findVisitorIdByToken(adapter: DatabaseAdapter, rawToken: string): Promise<number> {
  const token = rawToken.trim();
  const decoded = Buffer.from(token, 'base64url');
  if (
    !SESSION_TOKEN_PATTERN.test(token) ||
    decoded.length !== SESSION_TOKEN_BYTES ||
    decoded.toString('base64url') !== token
  ) {
    throw new LegacyClaimError('Visitor token is malformed; no locations were claimed.');
  }

  const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex');
  const result = await adapter.query(
    'SELECT id FROM visitors WHERE token_hash = ?',
    [tokenHash],
    'get',
  );
  const visitorId = Array.isArray(result.rows) ? Number(result.rows[0]) : Number.NaN;
  if (!Number.isSafeInteger(visitorId)) {
    throw new LegacyClaimError('Target visitor was not found; no locations were claimed.');
  }
  return visitorId;
}

function normalizeLocationIds(locationIds: number[]): number[] {
  if (!Array.isArray(locationIds) || locationIds.length === 0) {
    throw new LegacyClaimError('At least one explicit location id is required.');
  }
  const uniqueIds = new Set<number>();
  for (const id of locationIds) {
    uniqueIds.add(validatePositiveInteger(id, 'Location id'));
  }
  return [...uniqueIds].sort((a, b) => a - b);
}

function parsePositiveInteger(raw: string, flag: string): number {
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new LegacyClaimError(`Invalid value for ${flag}; provide a positive integer.`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    throw new LegacyClaimError(`Invalid value for ${flag}; provide a positive integer.`);
  }
  return value;
}

function validatePositiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new LegacyClaimError(`${label} must be a positive integer.`);
  }
  return value;
}

function extractIds(result: QueryResult | undefined): number[] {
  const ids = new Set<number>();
  for (const row of result?.rows ?? []) {
    const values = Array.isArray(row) ? row : [row];
    const id = Number(values[0]);
    if (Number.isSafeInteger(id) && id > 0) {
      ids.add(id);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && /unique constraint/i.test(error.message);
}

function formatClaimSummary(result: ClaimLegacyResult): string {
  const claimedLabel = result.dryRun ? 'wouldClaim' : 'claimed';
  return (
    `${result.dryRun ? 'Dry run' : 'Claim complete'}: visitor=${result.targetVisitorId} ` +
    `${claimedLabel}=[${formatIdList(result.claimedIds)}] ` +
    `missing=[${formatIdList(result.missingIds)}] ` +
    `skipped=[${formatIdList(result.skippedIds)}].`
  );
}

function formatIdList(ids: number[]): string {
  return ids.length > 0 ? ids.join(',') : 'none';
}

function describeClaimError(error: unknown): string {
  if (error instanceof LegacyClaimError) {
    return error.message;
  }
  if (error instanceof DatabaseConfigError) {
    return `Database configuration error: ${error.message}`;
  }
  if (error instanceof SchemaVerificationError) {
    return error.message;
  }
  const name = error instanceof Error ? error.name : 'UnknownError';
  return (
    `Legacy location claim failed unexpectedly (${name}). ` +
    'Check the database state before retrying.'
  );
}

function readEnvValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runClaimLegacyCli();
}
