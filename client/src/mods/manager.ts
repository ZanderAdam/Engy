import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline, type Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ModServerState } from '@engy/common';
import {
  assertExecutableNotWritable,
  bwrapArgs,
  findExecutable,
  resolveSandboxPaths,
  sandboxEnv,
  SANDBOX_SOCKET_NAME,
  type SandboxPaths,
} from './sandbox.js';

const HOST = '127.0.0.1';
const START_TIMEOUT_MS = 60_000;
const KILL_GRACE_MS = 5_000;
const STREAM_DRAIN_MS = 500;
const MAX_LOG_LINES = 500;
const MAX_LINE_CHARS = 2_000;
const INSTALL_BWRAP =
  'Mod servers run only in a sandbox. Install bubblewrap (for example: sudo apt install bubblewrap). If it is installed, your system blocks unprivileged user namespaces.';

export interface ModServerStartRequest extends SandboxPaths {
  modId: string;
  command: string[];
  basePath: string;
}

interface ModServerManagerOptions {
  onState: (state: ModServerState) => void;
  startTimeoutMs?: number;
  killGraceMs?: number;
  bwrapPath?: string;
}

interface Tunnel {
  port: number;
  socketDir: string;
  close: () => void;
}

interface ModServer {
  state: Omit<ModServerState, 'log'>;
  log: string[];
  child?: ChildProcess;
  stopRequested: boolean;
  failure?: string;
  launched: Promise<void>;
  done: Promise<void>;
  markDone: () => void;
}

const liveSandboxes = new Map<ChildProcess, string>();
const managers = new Set<ModServerManager>();

process.on('exit', () => {
  for (const [child, socketDir] of liveSandboxes) {
    child.kill('SIGKILL');
    rmSync(socketDir, { recursive: true, force: true });
  }
});

export async function stopAllModServers(): Promise<void> {
  await Promise.all([...managers].map((manager) => manager.stopAll()));
}

function isActive(server: ModServer): boolean {
  return server.state.status === 'starting' || server.state.status === 'running';
}

function snapshot(server: ModServer): ModServerState {
  return { ...server.state, log: [...server.log] };
}

function stoppedState(modId: string): ModServerState {
  return { modId, status: 'stopped', port: null, exitCode: null, error: null, log: [] };
}

function listen(server: Server, target: string | { host: string; port: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(typeof target === 'string' ? { path: target } : target, () => resolve());
  });
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await listen(probe, { host: HOST, port: 0 });
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/**
 * The daemon listens on both ends and the sandbox only connects out. The daemon
 * never follows a path that the sandbox can change.
 */
async function openTunnel(requestConnection: () => void): Promise<Tunnel> {
  const socketDir = mkdtempSync(path.join(os.tmpdir(), 'engy-mod-sock-'));
  const sockets = new Set<Socket>();
  const waiting: Socket[] = [];
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
  };

  const options = { allowHalfOpen: true, pauseOnConnect: true };
  const front = createServer(options, (client) => {
    track(client);
    waiting.push(client);
    client.once('close', () => {
      const index = waiting.indexOf(client);
      if (index !== -1) waiting.splice(index, 1);
    });
    requestConnection();
  });
  const back = createServer(options, (inner) => {
    track(inner);
    const client = waiting.shift();
    if (!client) {
      inner.destroy();
      return;
    }
    pipeline(client, inner, () => {});
    pipeline(inner, client, () => {});
  });

  const close = () => {
    front.close();
    back.close();
    for (const socket of sockets) socket.destroy();
    rmSync(socketDir, { recursive: true, force: true });
  };

  try {
    await listen(back, path.join(socketDir, SANDBOX_SOCKET_NAME));
    await listen(front, { host: HOST, port: 0 });
  } catch (err) {
    close();
    throw err;
  }
  return { port: (front.address() as AddressInfo).port, socketDir, close };
}

function collectLines(stream: Readable, log: string[]): void {
  let partial = '';
  const push = (line: string) => {
    log.push(line.replace(/\r$/, '').slice(0, MAX_LINE_CHARS));
    if (log.length > MAX_LOG_LINES) log.shift();
  };
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    const lines = chunk.split('\n');
    const rest = lines.pop() as string;
    for (const line of lines) {
      push(partial + line);
      partial = '';
    }
    partial = (partial + rest).slice(0, MAX_LINE_CHARS);
  });
  stream.on('end', () => {
    if (partial) push(partial);
    partial = '';
  });
}

function notFoundMessage(command: string): string {
  return `Command "${command}" was not found. Install it, or fix server.command in mod.json.`;
}

export class ModServerManager {
  private readonly servers = new Map<string, ModServer>();
  private readonly pending = new Map<string, Promise<ModServerState>>();
  private readonly onState: (state: ModServerState) => void;
  private readonly startTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly bwrapPath: string;

  constructor(options: ModServerManagerOptions) {
    this.onState = options.onState;
    this.startTimeoutMs = options.startTimeoutMs ?? START_TIMEOUT_MS;
    this.killGraceMs = options.killGraceMs ?? KILL_GRACE_MS;
    this.bwrapPath = options.bwrapPath ?? 'bwrap';
    managers.add(this);
  }

  async start(request: ModServerStartRequest): Promise<ModServerState> {
    const existing = this.servers.get(request.modId);
    if (existing && isActive(existing)) return snapshot(existing);

    let pending = this.pending.get(request.modId);
    if (!pending) {
      pending = this.startNew(request).finally(() => this.pending.delete(request.modId));
      this.pending.set(request.modId, pending);
    }
    return pending;
  }

  private async startNew(request: ModServerStartRequest): Promise<ModServerState> {
    if (!request.command[0]) {
      throw new Error('Cannot start the mod server: server.command in mod.json is empty.');
    }
    const paths = await resolveSandboxPaths(request);
    const executable = findExecutable(request.command[0], paths.cwd);
    if (executable) assertExecutableNotWritable(executable, paths.write);

    let markDone!: () => void;
    const done = new Promise<void>((resolve) => (markDone = resolve));
    const server: ModServer = {
      state: { ...stoppedState(request.modId), status: 'starting' },
      log: [],
      stopRequested: false,
      launched: Promise.resolve(),
      done,
      markDone,
    };
    this.servers.set(request.modId, server);

    this.emit(server);
    server.launched = this.launch(server, request, paths, executable).catch((err: Error) =>
      this.finish(server, 'failed', `The server could not start: ${err.message}`),
    );
    await server.launched;
    return snapshot(server);
  }

  async stop(modId: string): Promise<ModServerState> {
    await this.pending.get(modId)?.catch(() => {});
    const server = this.servers.get(modId);
    if (!server) return stoppedState(modId);
    if (isActive(server)) {
      server.stopRequested = true;
      await server.launched;
      this.end(server);
      await server.done;
    }
    return snapshot(server);
  }

  status(modId: string): ModServerState {
    const server = this.servers.get(modId);
    return server ? snapshot(server) : stoppedState(modId);
  }

  async stopAll(): Promise<void> {
    const modIds = new Set([...this.servers.keys(), ...this.pending.keys()]);
    await Promise.all([...modIds].map((modId) => this.stop(modId)));
  }

  private async launch(
    server: ModServer,
    request: ModServerStartRequest,
    paths: SandboxPaths,
    executable: string | null,
  ): Promise<void> {
    if (!executable) {
      this.finish(server, 'failed', notFoundMessage(request.command[0]));
      return;
    }
    const tunnel = await openTunnel(() => server.child?.stdin?.write('\n'));
    try {
      if (server.stopRequested) {
        tunnel.close();
        this.finish(server, 'stopped', null);
        return;
      }
      await this.spawnSandbox(server, request, paths, executable, tunnel);
    } catch (err) {
      tunnel.close();
      throw err;
    }
  }

  private async spawnSandbox(
    server: ModServer,
    request: ModServerStartRequest,
    paths: SandboxPaths,
    executable: string,
    tunnel: Tunnel,
  ): Promise<void> {
    const innerPort = await freePort();
    const command = request.command.map((arg) => arg.replaceAll('${PORT}', String(innerPort)));
    const args = bwrapArgs({
      paths,
      command,
      executable,
      socketDir: tunnel.socketDir,
      port: innerPort,
      basePath: request.basePath,
    });
    // bwrap's own environment stays readable at /proc/1/environ inside the sandbox.
    const child = spawn(this.bwrapPath, args, {
      env: sandboxEnv(innerPort, request.basePath) as NodeJS.ProcessEnv,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    });
    server.child = child;
    server.state.port = tunnel.port;
    liveSandboxes.set(child, tunnel.socketDir);
    child.stdin?.on('error', () => {});
    collectLines(child.stdout as Readable, server.log);
    collectLines(child.stderr as Readable, server.log);

    let sandboxUp = false;
    let serverExit: { code: number | null; signal: string | null } | undefined;
    const timer = setTimeout(() => {
      server.failure = `The server did not listen on port ${innerPort} within ${this.startTimeoutMs / 1000} seconds. Make server.command use \${PORT} or the PORT variable, and listen on 127.0.0.1.`;
      this.end(server);
    }, this.startTimeoutMs);

    createInterface({ input: child.stdio[3] as Readable }).on('line', (line) => {
      const [event, code, signal] = line.split(' ');
      if (event === 'up') sandboxUp = true;
      if (event === 'exit') {
        serverExit = {
          code: code === 'null' ? null : Number(code),
          signal: signal === 'null' ? null : signal,
        };
      }
      if (event === 'ready' && server.state.status === 'starting' && !server.stopRequested) {
        clearTimeout(timer);
        server.state.status = 'running';
        this.emit(server);
      }
    });

    let settled = false;
    const settle = (error: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      liveSandboxes.delete(child);
      tunnel.close();
      if (server.stopRequested) this.finish(server, 'stopped', null);
      else this.finish(server, 'failed', server.failure ?? error);
    };

    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    child.on('error', (err) => {
      if (!child.pid) settle(`bwrap could not start: ${err.message}. ${INSTALL_BWRAP}`);
    });
    child.once('exit', async (code, signal) => {
      // A process that holds a pipe open must not keep the state from ending.
      await Promise.race([closed, sleep(STREAM_DRAIN_MS, undefined, { ref: false })]);
      for (const stream of child.stdio) stream?.destroy();

      const exit = serverExit ?? { code, signal };
      server.state.exitCode = exit.code;
      if (!sandboxUp) {
        settle(`The sandbox did not start: ${server.log.at(-1) ?? signal}. ${INSTALL_BWRAP}`);
        return;
      }
      const reason = exit.signal ? `was ended by ${exit.signal}` : `exited with code ${exit.code}`;
      settle(`The server ${reason}. See the log.`);
    });
  }

  private end(server: ModServer): void {
    const child = server.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.stdin?.end();
    const kill = setTimeout(() => child.kill('SIGKILL'), this.killGraceMs);
    child.once('exit', () => clearTimeout(kill));
  }

  private finish(server: ModServer, status: 'stopped' | 'failed', error: string | null): void {
    server.state.status = status;
    server.state.port = null;
    server.state.error = error;
    this.emit(server);
    server.markDone();
  }

  private emit(server: ModServer): void {
    this.onState(snapshot(server));
  }
}
