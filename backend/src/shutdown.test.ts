import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  gracefulShutdown,
  registerGracefulShutdown,
  type ShutdownLogger,
} from './shutdown.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createFakeServer() {
  let closeCallback: ((error?: Error) => void) | undefined;
  const calls: string[] = [];
  const close = vi.fn((callback: (error?: Error) => void) => {
    calls.push('close');
    closeCallback = callback;
  });
  const closeIdleConnections = vi.fn(() => {
    calls.push('closeIdleConnections');
  });

  return {
    server: { close, closeIdleConnections },
    calls,
    completeClose: (error?: Error) => closeCallback?.(error),
  };
}

function createFakeLogger() {
  return {
    info: vi.fn<ShutdownLogger['info']>(),
    error: vi.fn<ShutdownLogger['error']>(),
  };
}

function spyOnShutdownTimer() {
  const unref = vi.fn();
  const handle = { unref } as unknown as NodeJS.Timeout;
  const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockReturnValue(handle);
  const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(() => undefined);

  return {
    unref,
    handle,
    setTimeoutSpy,
    clearTimeoutSpy,
    fireTimeout() {
      const [callback] = setTimeoutSpy.mock.calls[0] as [() => void, number];
      callback();
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

describe('graceful shutdown', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('waits for HTTP drain and database close before logging stopped and exiting 0', async () => {
    const { server, calls, completeClose } = createFakeServer();
    const database = deferred<void>();
    const closeDatabase = vi.fn(() => database.promise);
    const logger = createFakeLogger();
    const exit = vi.fn();
    const timer = spyOnShutdownTimer();

    const shutdownPromise = gracefulShutdown({
      server,
      closeDatabase,
      logger,
      signal: 'SIGTERM',
      exit,
    });

    expect(logger.info).toHaveBeenCalledWith(
      { signal: 'SIGTERM' },
      'Weather Starter shutting down',
    );
    expect(calls).toEqual(['close', 'closeIdleConnections']);
    expect(timer.setTimeoutSpy).toHaveBeenCalledWith(
      expect.any(Function),
      DEFAULT_SHUTDOWN_TIMEOUT_MS,
    );
    expect(timer.unref).toHaveBeenCalledTimes(1);
    expect(closeDatabase).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();

    // In-flight requests keep the exit pending until the HTTP server reports closed.
    completeClose();
    await flushMicrotasks();
    expect(closeDatabase).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();

    // Database cleanup is awaited before exiting cleanly.
    database.resolve();
    await shutdownPromise;
    expect(timer.clearTimeoutSpy).toHaveBeenCalledWith(timer.handle);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(logger.info).toHaveBeenLastCalledWith(
      { signal: 'SIGTERM', exitCode: 0 },
      'Weather Starter stopped',
    );
  });

  it('logs HTTP server close errors, still closes the database, and exits 1', async () => {
    const { server, completeClose } = createFakeServer();
    const closeDatabase = vi.fn().mockResolvedValue(undefined);
    const logger = createFakeLogger();
    const exit = vi.fn();
    const timer = spyOnShutdownTimer();
    const error = new Error('close failed');

    const shutdownPromise = gracefulShutdown({
      server,
      closeDatabase,
      logger,
      signal: 'SIGINT',
      exit,
    });
    completeClose(error);
    await shutdownPromise;

    expect(logger.error).toHaveBeenCalledWith(
      { err: error, signal: 'SIGINT' },
      'Weather Starter failed to close HTTP server',
    );
    expect(closeDatabase).toHaveBeenCalledTimes(1);
    expect(timer.clearTimeoutSpy).toHaveBeenCalledWith(timer.handle);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('logs database close errors and exits 1', async () => {
    const { server, completeClose } = createFakeServer();
    const error = new Error('database close failed');
    const closeDatabase = vi.fn().mockRejectedValue(error);
    const logger = createFakeLogger();
    const exit = vi.fn();
    const timer = spyOnShutdownTimer();

    const shutdownPromise = gracefulShutdown({
      server,
      closeDatabase,
      logger,
      signal: 'SIGTERM',
      exit,
    });
    completeClose();
    await shutdownPromise;

    expect(logger.error).toHaveBeenCalledWith(
      { err: error, signal: 'SIGTERM' },
      'Weather Starter failed to close database',
    );
    expect(timer.clearTimeoutSpy).toHaveBeenCalledWith(timer.handle);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("forces exit 1 through an unref'd timeout and ignores late cleanup", async () => {
    const { server, completeClose } = createFakeServer();
    const database = deferred<void>();
    const closeDatabase = vi.fn(() => database.promise);
    const logger = createFakeLogger();
    const exit = vi.fn();
    const timer = spyOnShutdownTimer();

    const shutdownPromise = gracefulShutdown({
      server,
      closeDatabase,
      logger,
      signal: 'SIGTERM',
      exit,
      timeoutMs: 250,
    });

    expect(timer.setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 250);
    expect(timer.unref).toHaveBeenCalledTimes(1);

    timer.fireTimeout();
    expect(logger.error).toHaveBeenCalledWith(
      { signal: 'SIGTERM', timeoutMs: 250 },
      'Weather Starter shutdown timed out; forcing exit',
    );
    expect(exit).toHaveBeenLastCalledWith(1);

    // Late connection drain and database close do not trigger a second exit or clean log.
    completeClose();
    await flushMicrotasks();
    database.resolve();
    await shutdownPromise;

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(logger.info).not.toHaveBeenCalledWith(
      expect.objectContaining({ exitCode: 1 }),
      'Weather Starter stopped',
    );
  });
});

describe('shutdown signal registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function createSignalTarget() {
    const handlers = new Map<string, () => void>();
    const on = vi.fn((signal: NodeJS.Signals, listener: () => void) => {
      handlers.set(signal, listener);
    });
    return {
      processTarget: { on },
      handlers,
      emit(signal: NodeJS.Signals) {
        handlers.get(signal)?.();
      },
    };
  }

  it('registers SIGTERM and SIGINT handlers', () => {
    const { server } = createFakeServer();
    const logger = createFakeLogger();
    const { processTarget, handlers } = createSignalTarget();
    const timer = spyOnShutdownTimer();

    registerGracefulShutdown({
      server,
      closeDatabase: vi.fn().mockResolvedValue(undefined),
      logger,
      exit: vi.fn(),
      processTarget,
    });

    expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM']);
    expect(timer.setTimeoutSpy).not.toHaveBeenCalled();
  });

  it('ignores repeated signals while the first shutdown is in progress', async () => {
    const { server, completeClose } = createFakeServer();
    const closeDatabase = vi.fn().mockResolvedValue(undefined);
    const logger = createFakeLogger();
    const exit = vi.fn();
    const timer = spyOnShutdownTimer();
    const { processTarget, emit } = createSignalTarget();

    registerGracefulShutdown({
      server,
      closeDatabase,
      logger,
      exit,
      processTarget,
    });

    emit('SIGTERM');
    emit('SIGTERM');
    emit('SIGINT');

    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(server.close).toHaveBeenCalledTimes(1);
    expect(server.closeIdleConnections).toHaveBeenCalledTimes(1);
    expect(timer.setTimeoutSpy).toHaveBeenCalledTimes(1);

    completeClose();
    await flushMicrotasks();

    expect(closeDatabase).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('exits 1 when shutdown fails unexpectedly', async () => {
    const { server } = createFakeServer();
    const logger = createFakeLogger();
    const error = new Error('logging failed');
    logger.info.mockImplementationOnce(() => {
      throw error;
    });
    const exit = vi.fn();
    const timer = spyOnShutdownTimer();
    const { processTarget, emit } = createSignalTarget();

    registerGracefulShutdown({
      server,
      closeDatabase: vi.fn().mockResolvedValue(undefined),
      logger,
      exit,
      processTarget,
    });

    emit('SIGTERM');
    await flushMicrotasks();

    expect(logger.error).toHaveBeenCalledWith(
      { err: error, signal: 'SIGTERM' },
      'Weather Starter shutdown failed',
    );
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(timer.setTimeoutSpy).not.toHaveBeenCalled();
  });
});
