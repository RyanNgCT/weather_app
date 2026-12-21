import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLocalAdapter, runMigrations, type DatabaseAdapter } from './dbAdapter.js';

const migrationsFolder = join(process.cwd(), 'backend', 'drizzle');

const legacyLocationColumns = [
  'latitude',
  'longitude',
  'created_at',
  'condition',
  'observed_at',
  'source',
  'area',
  'valid_period_text',
  'temperature_c',
  'humidity_percent',
  'rainfall_mm',
  'wind_speed_knots',
  'wind_direction_degrees',
  'forecast_low_c',
  'forecast_high_c',
  'uv_index',
  'psi_twenty_four_hourly',
  'pm25_one_hourly',
  'air_quality_region',
  'forecast_periods',
  'daily_forecast',
] as const;

type LegacyLocationRow = {
  latitude: number;
  longitude: number;
  createdAt: string;
  condition: string;
  observedAt: string;
  source: string;
  area: string;
  validPeriodText: string;
  temperatureC: number;
  humidityPercent: number;
  rainfallMm: number;
  windSpeedKnots: number;
  windDirectionDegrees: number;
  forecastLowC: number;
  forecastHighC: number;
  uvIndex: number;
  psiTwentyFourHourly: number;
  pm25OneHourly: number;
  airQualityRegion: string;
  forecastPeriods: string;
  dailyForecast: string;
};

describe('visitor ownership migrations', () => {
  let tempDir: string;
  const adapters: DatabaseAdapter[] = [];

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'weather-starter-migrations-test-'));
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

  it('applies all migrations from an empty database and creates the expected schema', async () => {
    const adapter = openAdapter('empty.db');

    await runMigrations(adapter, migrationsFolder);

    const tables = await adapter.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      [],
      'all',
    );
    expect(tables.rows).toEqual([['__drizzle_migrations'], ['locations'], ['visitors']]);

    const visitorColumns = await adapter.query(
      "SELECT name, type, \"notnull\", pk FROM pragma_table_info('visitors') ORDER BY cid",
      [],
      'all',
    );
    expect(visitorColumns.rows).toEqual([
      ['id', 'INTEGER', 1, 1],
      ['token_hash', 'TEXT', 1, 0],
      ['created_at', 'TEXT', 1, 0],
      ['last_used_at', 'TEXT', 1, 0],
    ]);

    const locationColumns = await adapter.query(
      "SELECT name, type, \"notnull\", pk FROM pragma_table_info('locations') ORDER BY cid",
      [],
      'all',
    );
    expect(locationColumns.rows).toEqual([
      ['id', 'INTEGER', 1, 1],
      ...legacyLocationColumns.map((name) => [
        name,
        ['latitude', 'longitude', ...snapshotNumberColumns].includes(name) ? 'REAL' : 'TEXT',
        ['latitude', 'longitude', 'created_at', 'forecast_periods', 'daily_forecast'].includes(name)
          ? 1
          : 0,
        0,
      ]),
      ['visitor_id', 'INTEGER', 0, 0],
    ]);

    const foreignKeys = await adapter.query(
      "SELECT \"table\", \"from\", \"to\" FROM pragma_foreign_key_list('locations') ORDER BY id, seq",
      [],
      'all',
    );
    expect(foreignKeys.rows).toEqual([['visitors', 'visitor_id', 'id']]);

    const indexes = await adapter.query(
      "SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      [],
      'all',
    );
    expect(indexes.rows).toEqual([
      ['locations_visitor_id_latitude_longitude_unique', 'locations'],
      ['visitors_token_hash_unique', 'visitors'],
    ]);

    await expectListColumns(
      adapter,
      'locations_visitor_id_latitude_longitude_unique',
      ['visitor_id', 'latitude', 'longitude'],
    );
    await expectListColumns(adapter, 'visitors_token_hash_unique', ['token_hash']);

    const uniqueIndexes = await adapter.query(
      'SELECT name, "unique" FROM pragma_index_list(\'locations\') ORDER BY name',
      [],
      'all',
    );
    expect(uniqueIndexes.rows).toEqual([['locations_visitor_id_latitude_longitude_unique', 1]]);

    const migrations = await adapter.query(
      'SELECT id, hash, created_at FROM __drizzle_migrations',
      [],
      'all',
    );
    expect(migrations.rows).toHaveLength(2);

    await expect(runMigrations(adapter, migrationsFolder)).resolves.toBeUndefined();
    const migrationsAfterRerun = await adapter.query(
      'SELECT id, hash, created_at FROM __drizzle_migrations',
      [],
      'all',
    );
    expect(migrationsAfterRerun.rows).toHaveLength(2);
  });

  it('preserves legacy rows when upgrading a pre-change database', async () => {
    const adapter = openAdapter('legacy.db');
    const legacyMigrationsFolder = await writeOriginalMigrationFolder(tempDir, migrationsFolder);

    await runMigrations(adapter, legacyMigrationsFolder);
    await expectListColumns(adapter, 'locations_latitude_longitude_unique', [
      'latitude',
      'longitude',
    ]);
    const preChangeTables = await adapter.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      [],
      'all',
    );
    expect(preChangeTables.rows).toEqual([['__drizzle_migrations'], ['locations']]);

    const legacyRows: LegacyLocationRow[] = [
      {
        latitude: 1.3521,
        longitude: 103.8198,
        createdAt: '2026-01-02T03:04:05',
        condition: 'Cloudy',
        observedAt: '2026-01-02T03:00:00',
        source: 'weather-api',
        area: 'Bishan',
        validPeriodText: '2 Jan 2026 3am - 6am',
        temperatureC: 27.5,
        humidityPercent: 84,
        rainfallMm: 1.2,
        windSpeedKnots: 5.4,
        windDirectionDegrees: 210,
        forecastLowC: 24.1,
        forecastHighC: 31.8,
        uvIndex: 7.2,
        psiTwentyFourHourly: 42,
        pm25OneHourly: 11,
        airQualityRegion: 'central',
        forecastPeriods: JSON.stringify([{ label: 'Now', forecast: 'Cloudy' }]),
        dailyForecast: JSON.stringify([
          {
            date: '2026-01-02',
            forecast: 'Cloudy',
            temperature_low_c: 24.1,
            temperature_high_c: 31.8,
          },
        ]),
      },
      {
        latitude: 1.3496,
        longitude: 103.7492,
        createdAt: '2026-01-03T08:15:00',
        condition: 'Light rain',
        observedAt: '2026-01-03T08:00:00',
        source: 'weather-api',
        area: 'Bukit Panjang',
        validPeriodText: '3 Jan 2026 8am - 12pm',
        temperatureC: 25.8,
        humidityPercent: 91,
        rainfallMm: 3.4,
        windSpeedKnots: 3.1,
        windDirectionDegrees: 145,
        forecastLowC: 23.7,
        forecastHighC: 29.4,
        uvIndex: 4.5,
        psiTwentyFourHourly: 55,
        pm25OneHourly: 19,
        airQualityRegion: 'west',
        forecastPeriods: JSON.stringify([{ label: 'Now', forecast: 'Light rain' }]),
        dailyForecast: JSON.stringify([
          {
            date: '2026-01-03',
            forecast: 'Light rain',
            temperature_low_c: 23.7,
            temperature_high_c: 29.4,
          },
        ]),
      },
    ];

    for (const row of legacyRows) {
      await adapter.query(insertLegacyLocationSql, legacyRowValues(row), 'run');
    }

    const rowsBefore = await adapter.query(
      `SELECT id, ${legacyLocationColumns.join(', ')} FROM locations ORDER BY id`,
      [],
      'all',
    );
    expect(rowsBefore.rows).toEqual(
      legacyRows.map((row, index) => [index + 1, ...legacyRowValues(row)]),
    );

    await runMigrations(adapter, migrationsFolder);

    const rowsAfter = await adapter.query(
      `SELECT id, visitor_id, ${legacyLocationColumns.join(', ')} FROM locations ORDER BY id`,
      [],
      'all',
    );
    expect(rowsAfter.rows).toEqual(
      legacyRows.map((row, index) => [index + 1, null, ...legacyRowValues(row)]),
    );

    const indexesAfter = await adapter.query(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'locations' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      [],
      'all',
    );
    expect(indexesAfter.rows).toEqual([['locations_visitor_id_latitude_longitude_unique']]);
    await expectListColumns(
      adapter,
      'locations_visitor_id_latitude_longitude_unique',
      ['visitor_id', 'latitude', 'longitude'],
    );

    const oldIndex = await adapter.query(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'locations_latitude_longitude_unique'",
      [],
      'all',
    );
    expect(oldIndex.rows).toEqual([]);

    const foreignKeys = await adapter.query(
      "SELECT \"table\", \"from\", \"to\" FROM pragma_foreign_key_list('locations') ORDER BY id, seq",
      [],
      'all',
    );
    expect(foreignKeys.rows).toEqual([['visitors', 'visitor_id', 'id']]);

    const migrations = await adapter.query(
      'SELECT id, hash, created_at FROM __drizzle_migrations',
      [],
      'all',
    );
    expect(migrations.rows).toHaveLength(2);
  });

  it('allows identical coordinates across visitors, rejects same-visitor duplicates, and hides legacy rows', async () => {
    const adapter = openAdapter('ownership.db');
    await runMigrations(adapter, migrationsFolder);

    const visitorA = await insertVisitor(adapter, 'visitor-a-token-hash', '2026-02-01T00:00:00');
    const visitorB = await insertVisitor(adapter, 'visitor-b-token-hash', '2026-02-02T00:00:00');
    expect(visitorA).not.toBe(visitorB);

    await insertLocation(adapter, null, 1.3521, 103.8198);
    await insertLocation(adapter, visitorA, 1.3521, 103.8198);
    await insertLocation(adapter, visitorB, 1.3521, 103.8198);

    await expect(insertLocation(adapter, visitorA, 1.3521, 103.8198)).rejects.toThrow(
      /UNIQUE constraint failed/,
    );

    const visitorALocations = await adapter.query(
      'SELECT visitor_id, latitude, longitude FROM locations WHERE visitor_id = ? ORDER BY id',
      [visitorA],
      'all',
    );
    expect(visitorALocations.rows).toEqual([[visitorA, 1.3521, 103.8198]]);

    const visitorBLocations = await adapter.query(
      'SELECT visitor_id, latitude, longitude FROM locations WHERE visitor_id = ? ORDER BY id',
      [visitorB],
      'all',
    );
    expect(visitorBLocations.rows).toEqual([[visitorB, 1.3521, 103.8198]]);

    const legacyLocations = await adapter.query(
      'SELECT visitor_id, latitude, longitude FROM locations WHERE visitor_id IS NULL ORDER BY id',
      [],
      'all',
    );
    expect(legacyLocations.rows).toEqual([[null, 1.3521, 103.8198]]);
  });
});

const snapshotNumberColumns = [
  'temperature_c',
  'humidity_percent',
  'rainfall_mm',
  'wind_speed_knots',
  'wind_direction_degrees',
  'forecast_low_c',
  'forecast_high_c',
  'uv_index',
  'psi_twenty_four_hourly',
  'pm25_one_hourly',
];

const insertLegacyLocationSql = `INSERT INTO locations (${legacyLocationColumns.join(', ')}) VALUES (${legacyLocationColumns.map(() => '?').join(', ')})`;

function legacyRowValues(row: LegacyLocationRow): unknown[] {
  return [
    row.latitude,
    row.longitude,
    row.createdAt,
    row.condition,
    row.observedAt,
    row.source,
    row.area,
    row.validPeriodText,
    row.temperatureC,
    row.humidityPercent,
    row.rainfallMm,
    row.windSpeedKnots,
    row.windDirectionDegrees,
    row.forecastLowC,
    row.forecastHighC,
    row.uvIndex,
    row.psiTwentyFourHourly,
    row.pm25OneHourly,
    row.airQualityRegion,
    row.forecastPeriods,
    row.dailyForecast,
  ];
}

async function insertVisitor(
  adapter: DatabaseAdapter,
  tokenHash: string,
  timestamp: string,
): Promise<number> {
  await adapter.query(
    'INSERT INTO visitors (token_hash, created_at, last_used_at) VALUES (?, ?, ?)',
    [tokenHash, timestamp, timestamp],
    'run',
  );
  const row = await adapter.query(
    'SELECT id FROM visitors WHERE token_hash = ?',
    [tokenHash],
    'get',
  );
  return Number(row.rows[0]);
}

async function insertLocation(
  adapter: DatabaseAdapter,
  visitorId: number | null,
  latitude: number,
  longitude: number,
): Promise<void> {
  await adapter.query(
    `INSERT INTO locations (visitor_id, latitude, longitude, created_at, forecast_periods, daily_forecast)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [visitorId, latitude, longitude, '2026-02-01T00:00:00', '[]', '[]'],
    'run',
  );
}

async function expectListColumns(
  adapter: DatabaseAdapter,
  indexName: string,
  expectedColumns: string[],
): Promise<void> {
  const columns = await adapter.query(
    'SELECT name FROM pragma_index_info(?) ORDER BY seqno',
    [indexName],
    'all',
  );
  expect(columns.rows).toEqual(expectedColumns.map((name) => [name]));
}

async function writeOriginalMigrationFolder(
  tempDir: string,
  realMigrationsFolder: string,
): Promise<string> {
  const journalPath = join(realMigrationsFolder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
    version: string;
    dialect: string;
    entries: Array<{ idx: number; tag: string }>;
  };
  const [initialEntry] = journal.entries;
  if (!initialEntry || !initialEntry.tag.startsWith('0000_')) {
    throw new Error('Expected the first migration to be the original 0000 migration');
  }

  const legacyMigrationsFolder = join(tempDir, 'pre-change-drizzle');
  await mkdir(join(legacyMigrationsFolder, 'meta'), { recursive: true });
  await writeFile(
    join(legacyMigrationsFolder, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries: [initialEntry] }),
  );
  await writeFile(
    join(legacyMigrationsFolder, `${initialEntry.tag}.sql`),
    await readFile(join(realMigrationsFolder, `${initialEntry.tag}.sql`), 'utf8'),
  );
  return legacyMigrationsFolder;
}
