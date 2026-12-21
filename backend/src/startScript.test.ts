import { EventEmitter } from 'node:events';
import { beforeAll, describe, expect, it, vi } from 'vitest';

interface StartScriptHelpers {
  forwardSignals(
    child: { killed: boolean; kill(signal: string): void },
    processTarget?: EventEmitter,
  ): { detach(): void };
  handleChildExit(
    code: number | null,
    signal: NodeJS.Signals | null,
    processTarget?: {
      pid: number;
      kill(pid: number, signal: string): void;
      exit(code: number): void;
    },
    detach?: () => void,
  ): void;
}

const startScriptUrl = new URL('../../scripts/start.mjs', import.meta.url).href;

let helpers: StartScriptHelpers;

beforeAll(async () => {
  helpers = (await import(startScriptUrl)) as StartScriptHelpers;
});

describe('start script signal forwarding', () => {
  it('forwards SIGINT and SIGTERM to a running child only once', () => {
    const child = { killed: false, kill: vi.fn() };
    const processTarget = new EventEmitter();
    const forwarding = helpers.forwardSignals(child, processTarget);

    processTarget.emit('SIGTERM');
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');

    child.killed = true;
    processTarget.emit('SIGINT');
    processTarget.emit('SIGTERM');
    expect(child.kill).toHaveBeenCalledTimes(1);

    forwarding.detach();
    child.killed = false;
    processTarget.emit('SIGINT');
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it('forwards SIGINT when the child is still running', () => {
    const child = { killed: false, kill: vi.fn() };
    const processTarget = new EventEmitter();
    helpers.forwardSignals(child, processTarget);

    processTarget.emit('SIGINT');
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGINT');
  });

  it('detaches handlers and re-raises a child terminating signal', () => {
    const order: string[] = [];
    const detach = vi.fn(() => {
      order.push('detach');
    });
    const processTarget = {
      pid: 4242,
      kill: vi.fn(() => {
        order.push('kill');
      }),
      exit: vi.fn(),
    };

    helpers.handleChildExit(null, 'SIGTERM', processTarget, detach);

    expect(order).toEqual(['detach', 'kill']);
    expect(processTarget.kill).toHaveBeenCalledWith(4242, 'SIGTERM');
    expect(processTarget.exit).not.toHaveBeenCalled();
  });

  it.each([
    [0, 0],
    [2, 2],
    [null, 0],
  ])('exits with the child exit code %j -> %i', (code, expectedCode) => {
    const detach = vi.fn();
    const processTarget = { pid: 1, kill: vi.fn(), exit: vi.fn() };

    helpers.handleChildExit(code, null, processTarget, detach);

    expect(detach).toHaveBeenCalledTimes(1);
    expect(processTarget.kill).not.toHaveBeenCalled();
    expect(processTarget.exit).toHaveBeenCalledExactlyOnceWith(expectedCode);
  });
});
