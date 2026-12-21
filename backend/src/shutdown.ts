export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

export interface ClosableServer {
  close(callback: (error?: Error) => void): unknown;
  closeIdleConnections(): void;
}

export interface ShutdownLogger {
  info(bindings: Record<string, unknown>, message: string): void;
  error(bindings: Record<string, unknown>, message: string): void;
}

export interface GracefulShutdownOptions {
  server: ClosableServer;
  closeDatabase: () => Promise<void>;
  logger: ShutdownLogger;
  signal: NodeJS.Signals;
  exit: (code: number) => void;
  timeoutMs?: number;
}

/**
 * Drains the HTTP server, closes idle keep-alive sockets, closes the database, and exits.
 * A hung connection triggers a single forced exit after `timeoutMs` via an unref'd timer.
 */
export async function gracefulShutdown(options: GracefulShutdownOptions): Promise<void> {
  const {
    server,
    closeDatabase,
    logger,
    signal,
    exit,
    timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
  } = options;

  logger.info({ signal }, 'Weather Starter shutting down');

  let timedOut = false;
  // Unref'd fallback so a hung connection cannot block termination forever.
  const forceExitTimer = setTimeout(() => {
    timedOut = true;
    logger.error({ signal, timeoutMs }, 'Weather Starter shutdown timed out; forcing exit');
    exit(1);
  }, timeoutMs);
  forceExitTimer.unref();

  let exitCode = 0;

  try {
    // Stop accepting new connections, let in-flight requests finish, and
    // release idle keep-alive sockets so server.close() can complete.
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => {
        if (error) {
          rejectClose(error);
          return;
        }
        resolveClose();
      });
      server.closeIdleConnections();
    });
  } catch (error) {
    exitCode = 1;
    logger.error({ err: error, signal }, 'Weather Starter failed to close HTTP server');
  }

  try {
    await closeDatabase();
  } catch (error) {
    exitCode = 1;
    logger.error({ err: error, signal }, 'Weather Starter failed to close database');
  }

  clearTimeout(forceExitTimer);
  if (timedOut) {
    return;
  }
  logger.info({ signal, exitCode }, 'Weather Starter stopped');
  exit(exitCode);
}

export interface SignalEmitter {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
}

export interface RegisterGracefulShutdownOptions extends Omit<GracefulShutdownOptions, 'signal'> {
  processTarget?: SignalEmitter;
}

/**
 * Registers SIGTERM and SIGINT handlers. Repeated signals are ignored while the first
 * shutdown is in progress so cleanup and exit only run once.
 */
export function registerGracefulShutdown(options: RegisterGracefulShutdownOptions): void {
  const { processTarget = process, logger, exit, ...shutdownOptions } = options;
  let shuttingDown = false;

  const handleSignal = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void gracefulShutdown({ ...shutdownOptions, logger, exit, signal }).catch((error: unknown) => {
      logger.error({ err: error, signal }, 'Weather Starter shutdown failed');
      exit(1);
    });
  };

  processTarget.on('SIGTERM', () => handleSignal('SIGTERM'));
  processTarget.on('SIGINT', () => handleSignal('SIGINT'));
}
