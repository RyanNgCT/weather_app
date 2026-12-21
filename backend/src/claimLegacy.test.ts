import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claimLegacyLocations,
  LegacyClaimError,
  parseClaimLegacyArgs,
  runClaimLegacyCli,
  VISITOR_TOKEN_ENV,
} from './claimLegacy.js';
import {
  createDatabaseAdapter,
  createLocalAdapter,
  runMigrations,
  type DatabaseAdapter,
} from './dbAdapter.js';
import type { DatabaseConfig } from './dbConfig.js';

const migrationsFolder = join(process.cwd(), 'backend', 'drizzle');
const databaseUrl = 'libsql://weather-secret.turso.io';
const authToken = 'super-secret-auth-token';

interface OwnershipRow {
  id: number;
  visitorId: number | null;
  latitude: number;
  longitude: number;
}

describe('parseClaimLegacyArgs', () => {
  it('parses explicit ids, flags, and deduplicates and sorts location ids', () => {
    expect(
      parseClaimLegacyArgs([
        '--visitor-id',
        '3',
        '--location-ids',
        '5,2',
        '--location-id',
        '2',
        '--dry-run',
        '--hosted',
      ]),
    ).toEqual({
      visitorId: 3,
      locationIds: [2, 5],
      dryRun: true,
      hosted: true,
    });
  });

  it.each([
    { label: 'missing location ids', args: ['--visitor-id', '3'] },
    { label: 'empty location list', args: ['--visitor-id', '3', '--location-ids', ''] },
    { label: 'non-numeric location id', args: ['--visitor-id', '3', '--location-ids', 'abc'] },
    { label: 'zero location id', args: ['--visitor-id', '3', '--location-id', '0'] },
    { label: 'missing visitor value', args: ['--location-ids', '1', '--visitor-id'] },
    { label: 'unknown flag', args: ['--location-ids', '1', '--silent'] },
  ])('rejects invalid arguments without echoing values: $label', ({ args }) => {
    let caught: unknown;
    try {
      parseClaimLegacyArgs(args);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LegacyClaimError);
    expect((caught as Error).message).not.toContain('abc');
  });
});

describe('claimLegacyLocations', () => {
  let tempDir: string;
  let adapter: DatabaseAdapter;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-claim-legacy-test-'));
    adapter = createLocalAdapter(join(tempDir, 'weather.db'));
    await runMigrations(adapter, migrationsFolder);
  });

  afterEach(async () => {
    await adapter.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('claims only explicitly listed legacy rows into the explicit visitor and reports missing and skipped ids', async () => {
    const visitorA = await insertVisitor(adapter, 'hash-a');
    const visitorB = await insertVisitor(adapter, 'hash-b');
    const legacyClaimed = await insertLocation(adapter, null, 1.35, 103.85);
    const legacyNotListed = await insertLocation(adapter, null, 1.4, 103.9);
    const ownedByB = await insertLocation(adapter, visitorB, 1.3, 103.8);

    const result = await claimLegacyLocations(adapter, {
      locationIds: [legacyClaimed, ownedByB, 9999],
      visitorId: visitorA,
    });

    expect(result).toEqual({
      targetVisitorId: visitorA,
      dryRun: false,
      claimedIds: [legacyClaimed],
      missingIds: [9999],
      skippedIds: [ownedByB],
    });
    expect(await readOwnership(adapter)).toEqual([
      {
        id: legacyClaimed,
        visitorId: visitorA,
        latitude: 1.35,
        longitude: 103.85,
      },
      {
        id: legacyNotListed,
        visitorId: null,
        latitude: 1.4,
        longitude: 103.9,
      },
      {
        id: ownedByB,
        visitorId: visitorB,
        latitude: 1.3,
        longitude: 103.8,
      },
    ]);
  });

  it('requires the target visitor to exist and leaves legacy rows unclaimed', async () => {
    await insertVisitor(adapter, 'hash-a');
    const legacy = await insertLocation(adapter, null, 1.35, 103.85);

    await expectClaimError(
      claimLegacyLocations(adapter, { locationIds: [legacy], visitorId: 999 }),
      /Target visitor was not found/,
    );

    expect(await readOwnership(adapter)).toEqual([
      {
        id: legacy,
        visitorId: null,
        latitude: 1.35,
        longitude: 103.85,
      },
    ]);
  });

  it('requires an explicit target visitor and explicit location ids', async () => {
    const visitor = await insertVisitor(adapter, 'hash-a');
    const legacy = await insertLocation(adapter, null, 1.35, 103.85);

    await expectClaimError(
      claimLegacyLocations(adapter, { locationIds: [legacy] }),
      /explicit target visitor/,
    );
    await expectClaimError(
      claimLegacyLocations(adapter, { locationIds: [legacy], visitorToken: '   ' }),
      /explicit target visitor/,
    );
    await expectClaimError(
      claimLegacyLocations(adapter, { locationIds: [], visitorId: visitor }),
      /explicit location id/,
    );
    await expectClaimError(
      claimLegacyLocations(adapter, { locationIds: [legacy], visitorId: 0 }),
      /positive integer/,
    );

    expect(await readOwnership(adapter)).toEqual([
      {
        id: legacy,
        visitorId: null,
        latitude: 1.35,
        longitude: 103.85,
      },
    ]);
  });

  it('rolls back the whole claim when any requested legacy row conflicts with the target visitor', async () => {
    const visitor = await insertVisitor(adapter, 'hash-a');
    const existing = await insertLocation(adapter, visitor, 1.35, 103.85);
    const compatible = await insertLocation(adapter, null, 1.4, 103.9);
    const conflicting = await insertLocation(adapter, null, 1.35, 103.85);

    const message = await expectClaimError(
      claimLegacyLocations(adapter, {
        locationIds: [compatible, conflicting],
        visitorId: visitor,
      }),
      /conflict with coordinates already saved by the target visitor/,
    );
    expect(message).toMatch(/No locations were claimed/);

    expect(await readOwnership(adapter)).toEqual([
      {
        id: existing,
        visitorId: visitor,
        latitude: 1.35,
        longitude: 103.85,
      },
      {
        id: compatible,
        visitorId: null,
        latitude: 1.4,
        longitude: 103.9,
      },
      {
        id: conflicting,
        visitorId: null,
        latitude: 1.35,
        longitude: 103.85,
      },
    ]);
  });

  it('leaves active rows owned by another visitor untouched even at the same coordinates', async () => {
    const visitorA = await insertVisitor(adapter, 'hash-a');
    const visitorB = await insertVisitor(adapter, 'hash-b');
    const legacy = await insertLocation(adapter, null, 1.35, 103.85);
    const ownedByB = await insertLocation(adapter, visitorB, 1.35, 103.85);

    const result = await claimLegacyLocations(adapter, {
      locationIds: [legacy, ownedByB],
      visitorId: visitorA,
    });

    expect(result).toEqual({
      targetVisitorId: visitorA,
      dryRun: false,
      claimedIds: [legacy],
      missingIds: [],
      skippedIds: [ownedByB],
    });
    expect(await readOwnership(adapter)).toEqual([
      {
        id: legacy,
        visitorId: visitorA,
        latitude: 1.35,
        longitude: 103.85,
      },
      {
        id: ownedByB,
        visitorId: visitorB,
        latitude: 1.35,
        longitude: 103.85,
      },
    ]);
  });

  it('resolves a visitor token with the same SHA-256 hash as visitors.ts without exposing it', async () => {
    const token = makeSessionToken();
    const tokenHash = hashSessionToken(token);
    const visitor = await insertVisitor(adapter, tokenHash);
    const legacy = await insertLocation(adapter, null, 1.35, 103.85);

    const result = await claimLegacyLocations(adapter, {
      locationIds: [legacy],
      visitorToken: `  ${token}\n`,
    });

    expect(result).toEqual({
      targetVisitorId: visitor,
      dryRun: false,
      claimedIds: [legacy],
      missingIds: [],
      skippedIds: [],
    });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(JSON.stringify(result)).not.toContain(tokenHash);
    expect(await readOwnership(adapter)).toEqual([
      {
        id: legacy,
        visitorId: visitor,
        latitude: 1.35,
        longitude: 103.85,
      },
    ]);
  });

  it('rejects malformed, unknown, or conflicting token selectors without leaking them', async () => {
    const visitor = await insertVisitor(adapter, 'hash-a');
    const legacy = await insertLocation(adapter, null, 1.35, 103.85);

    const malformedToken = 'not-a-valid-token-secret-value';
    const malformedMessage = await expectClaimError(
      claimLegacyLocations(adapter, { locationIds: [legacy], visitorToken: malformedToken }),
      /malformed/,
    );
    expect(malformedMessage).not.toContain(malformedToken);

    const unknownToken = makeSessionToken();
    const unknownHash = hashSessionToken(unknownToken);
    const notFoundMessage = await expectClaimError(
      claimLegacyLocations(adapter, { locationIds: [legacy], visitorToken: unknownToken }),
      /not found/,
    );
    expect(notFoundMessage).not.toContain(unknownToken);
    expect(notFoundMessage).not.toContain(unknownHash);

    const bothMessage = await expectClaimError(
      claimLegacyLocations(adapter, {
        locationIds: [legacy],
        visitorId: visitor,
        visitorToken: unknownToken,
      }),
      /not both/,
    );
    expect(bothMessage).not.toContain(unknownToken);
    expect(bothMessage).not.toContain(unknownHash);

    expect(await readOwnership(adapter)).toEqual([
      {
        id: legacy,
        visitorId: null,
        latitude: 1.35,
        longitude: 103.85,
      },
    ]);
  });

  it('reports what would be claimed in a dry run without changing the database', async () => {
    const visitorA = await insertVisitor(adapter, 'hash-a');
    const visitorB = await insertVisitor(adapter, 'hash-b');
    const legacy = await insertLocation(adapter, null, 1.35, 103.85);
    const ownedByB = await insertLocation(adapter, visitorB, 1.3, 103.8);

    const result = await claimLegacyLocations(adapter, {
      locationIds: [legacy, ownedByB, 404],
      visitorId: visitorA,
      dryRun: true,
    });

    expect(result).toEqual({
      targetVisitorId: visitorA,
      dryRun: true,
      claimedIds: [legacy],
      missingIds: [404],
      skippedIds: [ownedByB],
    });
    expect(await readOwnership(adapter)).toEqual([
      {
        id: legacy,
        visitorId: null,
        latitude: 1.35,
        longitude: 103.85,
      },
      {
        id: ownedByB,
        visitorId: visitorB,
        latitude: 1.3,
        longitude: 103.8,
      },
    ]);
  });
});

describe('claim legacy CLI', () => {
  let tempDir: string;
  let databasePath: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-claim-cli-test-'));
    databasePath = join(tempDir, 'weather.db');
    const setup = createLocalAdapter(databasePath);
    try {
      await runMigrations(setup, migrationsFolder);
    } finally {
      await setup.close();
    }
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  function localEnv(extra: Record<string, string> = {}): Record<string, string> {
    return { NODE_ENV: 'test', DATABASE_PATH: databasePath, ...extra };
  }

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

  async function seed(populate: (seedAdapter: DatabaseAdapter) => Promise<void>): Promise<void> {
    const seedAdapter = createLocalAdapter(databasePath);
    try {
      await populate(seedAdapter);
    } finally {
      await seedAdapter.close();
    }
  }

  async function ownership(): Promise<OwnershipRow[]> {
    const checkAdapter = createLocalAdapter(databasePath);
    try {
      return await readOwnership(checkAdapter);
    } finally {
      await checkAdapter.close();
    }
  }

  it('requires an explicit target visitor and location ids without auto-assigning to the first visitor', async () => {
    let visitor = 0;
    let legacy1 = 0;
    let legacy2 = 0;
    await seed(async (seedAdapter) => {
      visitor = await insertVisitor(seedAdapter, 'hash-a');
      legacy1 = await insertLocation(seedAdapter, null, 1.35, 103.85);
      legacy2 = await insertLocation(seedAdapter, null, 1.4, 103.9);
    });

    const missingVisitor = collectOutput();
    await expect(
      runClaimLegacyCli({
        env: localEnv(),
        args: ['--location-ids', `${legacy1},${legacy2}`],
        migrationsFolder,
        log: missingVisitor.log,
        errorLog: missingVisitor.errorLog,
      }),
    ).resolves.toBe(1);
    expect(missingVisitor.logs).toEqual([]);
    expect(missingVisitor.errors.join('\n')).toMatch(/explicit target visitor/);

    const missingLocations = collectOutput();
    await expect(
      runClaimLegacyCli({
        env: localEnv(),
        args: ['--visitor-id', String(visitor)],
        migrationsFolder,
        log: missingLocations.log,
        errorLog: missingLocations.errorLog,
      }),
    ).resolves.toBe(1);
    expect(missingLocations.logs).toEqual([]);
    expect(missingLocations.errors.join('\n')).toMatch(/explicit location id/);

    expect(await ownership()).toEqual([
      { id: legacy1, visitorId: null, latitude: 1.35, longitude: 103.85 },
      { id: legacy2, visitorId: null, latitude: 1.4, longitude: 103.9 },
    ]);
  });

  it('claims explicit legacy rows for --visitor-id, reports missing/skipped rows, and closes the adapter', async () => {
    let visitorA = 0;
    let visitorB = 0;
    let legacyClaimed = 0;
    let legacyNotListed = 0;
    let ownedByB = 0;
    await seed(async (seedAdapter) => {
      visitorA = await insertVisitor(seedAdapter, 'hash-a');
      visitorB = await insertVisitor(seedAdapter, 'hash-b');
      legacyClaimed = await insertLocation(seedAdapter, null, 1.35, 103.85);
      legacyNotListed = await insertLocation(seedAdapter, null, 1.4, 103.9);
      ownedByB = await insertLocation(seedAdapter, visitorB, 1.3, 103.8);
    });

    const closeSpy = vi.fn(async () => {});
    const openedAdapters: DatabaseAdapter[] = [];
    const createAdapter = (config: DatabaseConfig): DatabaseAdapter => {
      const base = createDatabaseAdapter(config);
      const wrapped: DatabaseAdapter = {
        ...base,
        close: async () => {
          await closeSpy();
          await base.close();
        },
      };
      openedAdapters.push(wrapped);
      return wrapped;
    };
    const output = collectOutput();

    const code = await runClaimLegacyCli({
      env: localEnv(),
      args: [
        '--visitor-id',
        String(visitorA),
        '--location-ids',
        `${legacyClaimed},${ownedByB},9999`,
      ],
      migrationsFolder,
      createAdapter,
      log: output.log,
      errorLog: output.errorLog,
    });

    expect(code).toBe(0);
    expect(openedAdapters).toHaveLength(1);
    expect(closeSpy).toHaveBeenCalledOnce();
    expect(output.errors).toEqual([]);
    expect(output.logs).toHaveLength(1);
    expect(output.logs[0]).toContain(`visitor=${visitorA}`);
    expect(output.logs[0]).toContain(`claimed=[${legacyClaimed}]`);
    expect(output.logs[0]).toContain('missing=[9999]');
    expect(output.logs[0]).toContain(`skipped=[${ownedByB}]`);

    expect(await ownership()).toEqual([
      { id: legacyClaimed, visitorId: visitorA, latitude: 1.35, longitude: 103.85 },
      { id: legacyNotListed, visitorId: null, latitude: 1.4, longitude: 103.9 },
      { id: ownedByB, visitorId: visitorB, latitude: 1.3, longitude: 103.8 },
    ]);
  });

  it('supports --dry-run and WEATHER_VISITOR_TOKEN without printing the token or hash', async () => {
    const token = makeSessionToken();
    const tokenHash = hashSessionToken(token);
    let visitor = 0;
    let legacy = 0;
    await seed(async (seedAdapter) => {
      visitor = await insertVisitor(seedAdapter, tokenHash);
      legacy = await insertLocation(seedAdapter, null, 1.35, 103.85);
    });
    const env = localEnv({ [VISITOR_TOKEN_ENV]: token });

    const dryRun = collectOutput();
    await expect(
      runClaimLegacyCli({
        env,
        args: ['--location-ids', String(legacy), '--dry-run'],
        migrationsFolder,
        log: dryRun.log,
        errorLog: dryRun.errorLog,
      }),
    ).resolves.toBe(0);
    expect(dryRun.errors).toEqual([]);
    expect(dryRun.logs).toHaveLength(1);
    expect(dryRun.logs[0]).toMatch(/^Dry run:/);
    expect(dryRun.logs[0]).toContain(`visitor=${visitor}`);
    expect(dryRun.logs[0]).toContain(`wouldClaim=[${legacy}]`);
    expect(dryRun.logs[0]).not.toContain(token);
    expect(dryRun.logs[0]).not.toContain(tokenHash);
    expect(await ownership()).toEqual([
      { id: legacy, visitorId: null, latitude: 1.35, longitude: 103.85 },
    ]);

    const claim = collectOutput();
    await expect(
      runClaimLegacyCli({
        env,
        args: ['--location-id', String(legacy)],
        migrationsFolder,
        log: claim.log,
        errorLog: claim.errorLog,
      }),
    ).resolves.toBe(0);
    expect(claim.errors).toEqual([]);
    expect(claim.logs).toHaveLength(1);
    expect(claim.logs[0]).toMatch(/^Claim complete:/);
    expect(claim.logs[0]).toContain(`claimed=[${legacy}]`);
    expect(claim.logs[0]).not.toContain(token);
    expect(claim.logs[0]).not.toContain(tokenHash);
    expect(await ownership()).toEqual([
      { id: legacy, visitorId: visitor, latitude: 1.35, longitude: 103.85 },
    ]);
  });

  it('rejects conflicting selectors and hosted requests without credentials before connecting', async () => {
    const token = makeSessionToken();
    const createAdapter = vi.fn((_config: DatabaseConfig): DatabaseAdapter => {
      throw new Error('CLI must not connect for rejected options');
    });

    const bothOutput = collectOutput();
    await expect(
      runClaimLegacyCli({
        env: localEnv({ [VISITOR_TOKEN_ENV]: token }),
        args: ['--visitor-id', '1', '--location-ids', '1'],
        migrationsFolder,
        createAdapter,
        log: bothOutput.log,
        errorLog: bothOutput.errorLog,
      }),
    ).resolves.toBe(1);
    expect(bothOutput.errors.join('\n')).toMatch(/not both/);
    expect(bothOutput.errors.join('\n')).not.toContain(token);

    const hostedOutput = collectOutput();
    await expect(
      runClaimLegacyCli({
        env: localEnv(),
        args: ['--hosted', '--visitor-id', '1', '--location-ids', '1'],
        migrationsFolder,
        createAdapter,
        log: hostedOutput.log,
        errorLog: hostedOutput.errorLog,
      }),
    ).resolves.toBe(1);
    expect(hostedOutput.errors.join('\n')).toMatch(/Remote database storage is required/);

    const testHostedOutput = collectOutput();
    await expect(
      runClaimLegacyCli({
        env: localEnv({ TURSO_DATABASE_URL: databaseUrl, TURSO_AUTH_TOKEN: authToken }),
        args: ['--hosted', '--visitor-id', '1', '--location-ids', '1'],
        migrationsFolder,
        createAdapter,
        log: testHostedOutput.log,
        errorLog: testHostedOutput.errorLog,
      }),
    ).resolves.toBe(1);
    const testHostedErrors = testHostedOutput.errors.join('\n');
    expect(testHostedErrors).toMatch(/not allowed when NODE_ENV=test/);
    expect(testHostedErrors).not.toContain(databaseUrl);
    expect(testHostedErrors).not.toContain(authToken);

    expect(createAdapter).not.toHaveBeenCalled();
  });

  it('fails safely and closes the adapter when the database schema is not migrated', async () => {
    let closed = false;
    const createAdapter = (config: DatabaseConfig): DatabaseAdapter => {
      const base = createDatabaseAdapter(config);
      return {
        ...base,
        close: async () => {
          closed = true;
          await base.close();
        },
      };
    };
    const output = collectOutput();

    const code = await runClaimLegacyCli({
      env: { NODE_ENV: 'test', DATABASE_PATH: join(tempDir, 'unmigrated.db') },
      args: ['--visitor-id', '1', '--location-ids', '1'],
      migrationsFolder,
      createAdapter,
      log: output.log,
      errorLog: output.errorLog,
    });

    expect(code).toBe(1);
    expect(closed).toBe(true);
    expect(output.logs).toEqual([]);
    expect(output.errors.join('\n')).toMatch(/Database schema verification failed/);
    expect(output.errors.join('\n')).toMatch(/node backend\/dist\/migrate\.js --hosted/);
  });

  it('rolls back conflicting claims from the CLI without partial updates', async () => {
    let visitor = 0;
    let existing = 0;
    let compatible = 0;
    let conflicting = 0;
    await seed(async (seedAdapter) => {
      visitor = await insertVisitor(seedAdapter, 'hash-a');
      existing = await insertLocation(seedAdapter, visitor, 1.35, 103.85);
      compatible = await insertLocation(seedAdapter, null, 1.4, 103.9);
      conflicting = await insertLocation(seedAdapter, null, 1.35, 103.85);
    });
    const output = collectOutput();

    const code = await runClaimLegacyCli({
      env: localEnv(),
      args: ['--visitor-id', String(visitor), '--location-ids', `${compatible},${conflicting}`],
      migrationsFolder,
      log: output.log,
      errorLog: output.errorLog,
    });

    expect(code).toBe(1);
    expect(output.logs).toEqual([]);
    expect(output.errors.join('\n')).toMatch(/conflict/);
    expect(output.errors.join('\n')).toMatch(/No locations were claimed/);
    expect(await ownership()).toEqual([
      { id: existing, visitorId: visitor, latitude: 1.35, longitude: 103.85 },
      { id: compatible, visitorId: null, latitude: 1.4, longitude: 103.9 },
      { id: conflicting, visitorId: null, latitude: 1.35, longitude: 103.85 },
    ]);
  });
});

async function insertVisitor(
  adapter: DatabaseAdapter,
  tokenHash: string,
  timestamp = '2026-01-01T00:00:00',
): Promise<number> {
  const result = await adapter.query(
    'INSERT INTO visitors (token_hash, created_at, last_used_at) VALUES (?, ?, ?) RETURNING id',
    [tokenHash, timestamp, timestamp],
    'get',
  );
  return Number((result.rows as unknown[])[0]);
}

async function insertLocation(
  adapter: DatabaseAdapter,
  visitorId: number | null,
  latitude: number,
  longitude: number,
): Promise<number> {
  const result = await adapter.query(
    `INSERT INTO locations (visitor_id, latitude, longitude, created_at, forecast_periods, daily_forecast)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    [visitorId, latitude, longitude, '2026-01-01T00:00:00', '[]', '[]'],
    'get',
  );
  return Number((result.rows as unknown[])[0]);
}

async function readOwnership(adapter: DatabaseAdapter): Promise<OwnershipRow[]> {
  const result = await adapter.query(
    'SELECT id, visitor_id, latitude, longitude FROM locations ORDER BY id',
    [],
    'all',
  );
  return result.rows.map((row) => {
    const [id, visitorId, latitude, longitude] = row as unknown[];
    return {
      id: Number(id),
      visitorId: visitorId === null || visitorId === undefined ? null : Number(visitorId),
      latitude: Number(latitude),
      longitude: Number(longitude),
    };
  });
}

async function expectClaimError(promise: Promise<unknown>, pattern: RegExp): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(LegacyClaimError);
  const message = (error as Error).message;
  expect(message).toMatch(pattern);
  return message;
}

function makeSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
