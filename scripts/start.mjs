import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function forwardSignals(child, processTarget = process) {
  const listeners = new Map();

  for (const signal of ['SIGINT', 'SIGTERM']) {
    const listener = () => {
      if (!child.killed) {
        child.kill(signal);
      }
    };
    listeners.set(signal, listener);
    processTarget.on(signal, listener);
  }

  return {
    detach() {
      for (const [signal, listener] of listeners) {
        processTarget.removeListener(signal, listener);
      }
    },
  };
}

export function handleChildExit(code, signal, processTarget = process, detach = () => {}) {
  detach();
  if (signal) {
    // Re-raise the child's terminating signal after detaching listeners so the wrapper exits
    // with the same signal instead of re-entering its forwarding handler.
    processTarget.kill(processTarget.pid, signal);
    return;
  }
  processTarget.exit(code ?? 0);
}

function main() {
  const nodeOptions = [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning']
    .filter(Boolean)
    .join(' ');

  const child = spawn('node', ['backend/dist/server.js'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NODE_OPTIONS: nodeOptions,
    },
  });

  const forwarding = forwardSignals(child);

  child.on('exit', (code, signal) => {
    handleChildExit(code, signal, process, forwarding.detach);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
