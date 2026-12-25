// Runs inside the sandbox: node sandbox-bridge.mjs <socket> <port> <command> [args...]
import { spawn } from 'node:child_process';
import { writeSync } from 'node:fs';
import console from 'node:console';
import { connect } from 'node:net';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { clearInterval, setInterval } from 'node:timers';

const HOST = '127.0.0.1';
const [socketPath, port, command, ...args] = process.argv.slice(2);

const report = (line) => writeSync(3, `${line}\n`);
report('up');

const server = spawn(command, args, { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
server.on('error', (err) => {
  console.error(err.message);
  report('exit 127 null');
  process.exit(127);
});
server.on('exit', (code, signal) => {
  report(`exit ${code} ${signal}`);
  process.exit(code ?? 1);
});

function pipeToServer() {
  const outer = connect({ path: socketPath, allowHalfOpen: true });
  const inner = connect({ host: HOST, port: Number(port), allowHalfOpen: true });
  const drop = () => {
    outer.destroy();
    inner.destroy();
  };
  outer.on('error', drop);
  inner.on('error', drop);
  outer.pipe(inner);
  inner.pipe(outer);
}

function stopServer() {
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    process.exit(0);
  }
}

// The daemon writes one line for each new connection, and closes stdin to stop.
createInterface({ input: process.stdin }).on('line', pipeToServer).on('close', stopServer);

const probe = setInterval(() => {
  const socket = connect({ host: HOST, port: Number(port) });
  socket.on('error', () => socket.destroy());
  socket.on('connect', () => {
    socket.destroy();
    clearInterval(probe);
    report('ready');
  });
}, 100);
