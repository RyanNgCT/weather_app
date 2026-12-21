import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import pino from 'pino';

const logPath = process.env.LOG_FILE_PATH ?? join(process.cwd(), 'backend', 'logs', 'app.log');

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

function createDefaultStream(): pino.DestinationStream | undefined {
  if (process.env.NODE_ENV === 'test') {
    return undefined;
  }
  mkdirSync(join(logPath, '..'), { recursive: true });
  return pino.multistream([
    { stream: process.stdout },
    { stream: pino.destination({ dest: logPath, sync: false }) },
  ]);
}

export const logger = createLogger(createDefaultStream());
