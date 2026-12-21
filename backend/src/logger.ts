import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import pino from 'pino';

export const logRedaction = {
  paths: [
    'req.headers.cookie',
    'req.headers.authorization',
    'req.headers["x-api-key"]',
    'res.headers["set-cookie"]',
  ],
  censor: '[Redacted]',
};

export interface CreateLoggerOptions {
  level?: string;
}

export interface FileLogStream extends pino.DestinationStream {
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface DefaultStreamOptions {
  stdout?: pino.DestinationStream;
  createFileStream?: (logPath: string) => FileLogStream;
}

/**
 * Resolves the optional file log destination:
 * - `LOG_FILE_PATH` overrides the default when set.
 * - Production writes to the writable temp directory (`/tmp/weather-app.log` on Linux containers).
 * - Local development keeps `backend/logs/app.log`.
 */
export function resolveLogPath(): string {
  const configuredPath = process.env.LOG_FILE_PATH?.trim();
  if (configuredPath) {
    return configuredPath;
  }
  if (process.env.NODE_ENV === 'production') {
    return join(tmpdir(), 'weather-app.log');
  }
  return join(process.cwd(), 'backend', 'logs', 'app.log');
}

export function getLoggerOptions(): pino.LoggerOptions {
  return {
    level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
    base: {
      service: 'weather-starter',
    },
    redact: logRedaction,
  };
}

/**
 * Creates a logger with the shared production options, always applying redaction.
 * Tests can pass a destination stream and level to capture and inspect output.
 */
export function createLogger(
  stream?: pino.DestinationStream,
  options: CreateLoggerOptions = {},
): pino.Logger {
  const loggerOptions = getLoggerOptions();
  return pino(
    {
      ...loggerOptions,
      level: options.level ?? loggerOptions.level,
      redact: logRedaction,
    },
    stream,
  );
}

/**
 * Creates the default stdout/file stream pair. Destinations are synchronous so log lines
 * written during graceful shutdown are not lost when the process exits.
 * Exported for focused tests of path, fallback, and error-handling behavior.
 */
export function createDefaultStream(
  options: DefaultStreamOptions = {},
): pino.DestinationStream | undefined {
  // Tests stay silent and must not create log directories or files.
  if (process.env.NODE_ENV === 'test') {
    return undefined;
  }

  const stdout = options.stdout ?? pino.destination({ dest: 1, sync: true });
  const createFileStream =
    options.createFileStream ??
    ((logPath: string) => pino.destination({ dest: logPath, sync: true }));

  const logPath = resolveLogPath();
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    const fileStream = createFileStream(logPath);
    fileStream.on('error', () => {
      // Keep stdout logging available if the optional log file cannot be written.
    });
    return pino.multistream([{ stream: stdout }, { stream: fileStream }]);
  } catch {
    // File logging is best-effort; stdout remains the primary container log stream.
    return stdout;
  }
}

export const logger = createLogger(createDefaultStream());
