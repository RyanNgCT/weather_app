import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { createDatabaseAdapter, runMigrations } from './dbAdapter.js';
import { resolveDatabaseConfig } from './dbConfig.js';
import { defaultMigrationsFolder, verifySchema } from './schemaVerification.js';
import { locations, visitors, type WeatherSnapshot } from './schema.js';

export interface LocationRecord {
  id: number;
  latitude: number;
  longitude: number;
  created_at: string;
  weather: WeatherSnapshot;
}

export interface VisitorRecord {
  id: number;
  tokenHash: string;
  createdAt: string;
  lastUsedAt: string;
}

type LocationRow = typeof locations.$inferSelect;
type VisitorRow = typeof visitors.$inferSelect;

const defaultWeather: WeatherSnapshot = {
  condition: 'Not refreshed',
  observed_at: null,
  source: 'not-refreshed',
  area: null,
  valid_period_text: null,
  temperature_c: null,
  humidity_percent: null,
  rainfall_mm: null,
  wind_speed_knots: null,
  wind_direction_degrees: null,
  forecast_low_c: null,
  forecast_high_c: null,
  uv_index: null,
  psi_twenty_four_hourly: null,
  pm25_one_hourly: null,
  air_quality_region: null,
  forecast_periods: [],
  daily_forecast: [],
};

const adapter = createDatabaseAdapter(resolveDatabaseConfig());
const db = drizzle(adapter.query, adapter.batch, { schema: { locations, visitors } });
const migrationsFolder = defaultMigrationsFolder();

if (process.env.NODE_ENV === 'production') {
  // Production containers verify the expected schema instead of racing to
  // apply migrations at startup. Operators run the explicit migration command
  // (`node backend/dist/migrate.js --hosted` in containers/CI, or
  // `npm run db:migrate:hosted` in a development checkout) before deploying.
  try {
    await verifySchema(adapter, migrationsFolder);
  } catch (error) {
    try {
      await adapter.close();
    } catch {
      // Preserve the clear schema verification error for the operator.
    }
    throw error;
  }
} else {
  // Local development and tests keep automatic migrations.
  await runMigrations(adapter, migrationsFolder);
}

export async function listLocations(visitorId: number): Promise<LocationRecord[]> {
  return (
    await db
      .select()
      .from(locations)
      .where(eq(locations.visitorId, visitorId))
      .orderBy(desc(locations.createdAt), desc(locations.id))
      .all()
  ).map(rowToRecord);
}

export async function createLocation(
  visitorId: number,
  latitude: number,
  longitude: number,
): Promise<LocationRecord> {
  const duplicate = await db
    .select({ id: locations.id })
    .from(locations)
    .where(
      and(
        eq(locations.visitorId, visitorId),
        eq(locations.latitude, latitude),
        eq(locations.longitude, longitude),
      ),
    )
    .get();

  if (duplicate) {
    const error = new Error('Location already exists');
    error.name = 'DuplicateLocationError';
    throw error;
  }

  const createdAt = new Date().toISOString().slice(0, 19);
  const weather = weatherToColumns(defaultWeather);
  const row = await db
    .insert(locations)
    .values({
      visitorId,
      latitude,
      longitude,
      createdAt,
      ...weather,
    })
    .returning()
    .get();

  return rowToRecord(row);
}

export async function getLocation(
  visitorId: number,
  locationId: number,
): Promise<LocationRecord | null> {
  const row = await db
    .select()
    .from(locations)
    .where(and(eq(locations.id, locationId), eq(locations.visitorId, visitorId)))
    .get();
  return row ? rowToRecord(row) : null;
}

export async function updateWeather(
  visitorId: number,
  locationId: number,
  weather: WeatherSnapshot,
): Promise<LocationRecord | null> {
  const columns = weatherToColumns(weather);
  const row = await db
    .update(locations)
    .set(columns)
    .where(and(eq(locations.id, locationId), eq(locations.visitorId, visitorId)))
    .returning()
    .get();

  return row ? rowToRecord(row) : null;
}

/** Deletes a location owned by the visitor. Returns false when missing or not owned. */
export async function deleteLocation(visitorId: number, locationId: number): Promise<boolean> {
  const row = await db
    .delete(locations)
    .where(and(eq(locations.id, locationId), eq(locations.visitorId, visitorId)))
    .returning({ id: locations.id })
    .get();

  return row !== undefined;
}

export async function findVisitorByTokenHash(tokenHash: string): Promise<VisitorRecord | null> {
  const row = await db.select().from(visitors).where(eq(visitors.tokenHash, tokenHash)).get();
  return row ? visitorRowToRecord(row) : null;
}

export async function createVisitor(tokenHash: string, timestamp: string): Promise<VisitorRecord> {
  const row = await db
    .insert(visitors)
    .values({ tokenHash, createdAt: timestamp, lastUsedAt: timestamp })
    .returning()
    .get();

  return visitorRowToRecord(row);
}

/** Updates a visitor's last-used timestamp. Returns false when no such visitor exists. */
export async function touchVisitorLastUsedAt(id: number, timestamp: string): Promise<boolean> {
  const row = await db
    .update(visitors)
    .set({ lastUsedAt: timestamp })
    .where(eq(visitors.id, id))
    .returning({ id: visitors.id })
    .get();

  return row !== undefined;
}

/**
 * Deletes visitors whose last_used_at is at or before `cutoff`, along with the
 * locations they own. Legacy locations (visitor_id IS NULL) and active visitors
 * are never touched. Both deletes run in one batch/transaction so a failure rolls
 * both back. visitors.last_used_at is not indexed yet; add an index in a future
 * migration if the hourly cleanup scan becomes a performance concern.
 */
export async function pruneExpiredVisitors(cutoff: string | Date): Promise<void> {
  const cutoffTimestamp = typeof cutoff === 'string' ? cutoff : cutoff.toISOString();
  await adapter.batch([
    {
      sql: 'DELETE FROM locations WHERE visitor_id IN (SELECT id FROM visitors WHERE last_used_at <= ?)',
      params: [cutoffTimestamp],
      method: 'run',
    },
    {
      sql: 'DELETE FROM visitors WHERE last_used_at <= ?',
      params: [cutoffTimestamp],
      method: 'run',
    },
  ]);
}

export async function closeDatabase(): Promise<void> {
  await adapter.close();
}

export async function resetStore(): Promise<void> {
  await db.delete(locations).run();
  await db.delete(visitors).run();
  await adapter.query(
    "DELETE FROM sqlite_sequence WHERE name IN ('locations', 'visitors')",
    [],
    'run',
  );
}

function weatherToColumns(weather: WeatherSnapshot) {
  return {
    condition: weather.condition,
    observedAt: weather.observed_at,
    source: weather.source,
    area: weather.area,
    validPeriodText: weather.valid_period_text,
    temperatureC: weather.temperature_c,
    humidityPercent: weather.humidity_percent,
    rainfallMm: weather.rainfall_mm,
    windSpeedKnots: weather.wind_speed_knots,
    windDirectionDegrees: weather.wind_direction_degrees,
    forecastLowC: weather.forecast_low_c,
    forecastHighC: weather.forecast_high_c,
    uvIndex: weather.uv_index,
    psiTwentyFourHourly: weather.psi_twenty_four_hourly,
    pm25OneHourly: weather.pm25_one_hourly,
    airQualityRegion: weather.air_quality_region,
    forecastPeriods: weather.forecast_periods,
    dailyForecast: weather.daily_forecast,
  };
}

function visitorRowToRecord(row: VisitorRow): VisitorRecord {
  return {
    id: row.id,
    tokenHash: row.tokenHash,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
  };
}

function rowToRecord(row: LocationRow): LocationRecord {
  return {
    id: row.id,
    latitude: row.latitude,
    longitude: row.longitude,
    created_at: row.createdAt,
    weather: {
      condition: row.condition,
      observed_at: row.observedAt,
      source: row.source,
      area: row.area,
      valid_period_text: row.validPeriodText,
      temperature_c: row.temperatureC,
      humidity_percent: row.humidityPercent,
      rainfall_mm: row.rainfallMm,
      wind_speed_knots: row.windSpeedKnots,
      wind_direction_degrees: row.windDirectionDegrees,
      forecast_low_c: row.forecastLowC,
      forecast_high_c: row.forecastHighC,
      uv_index: row.uvIndex,
      psi_twenty_four_hourly: row.psiTwentyFourHourly,
      pm25_one_hourly: row.pm25OneHourly,
      air_quality_region: row.airQualityRegion,
      forecast_periods: row.forecastPeriods,
      daily_forecast: row.dailyForecast,
    },
  };
}
