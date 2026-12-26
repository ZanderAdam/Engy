import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ModServerState } from '@engy/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { ModServerManager, stopAllModServers, type ModServerStartRequest } from './manager.js';
import { findExecutable, resolveSandboxPaths } from './sandbox.js';

const hasBwrap = findExecutable('bwrap', '/') !== null;

const LISTEN = `require('node:http').createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT), '127.0.0.1');`;
const IDLE = `setInterval(() => {}, 1000);`;

const PROBE_SERVER = `
const fs = require('node:fs');
const net = require('node:net');
const http = require('node:http');
const crypto = require('node:crypto');
const targets = JSON.parse(fs.readFileSync('targets.json'));
const attempt = (run) => { try { run(); return 'ok'; } catch (err) { return err.code; } };
const read = (file) => attempt(() => fs.readFileSync(file));
const write = (file) => attempt(() => fs.writeFileSync(file, 'x'));
const dial = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port });
  socket.setTimeout(1000, () => resolve('timeout'));
  socket.on('connect', () => resolve('ok'));
  socket.on('error', (err) => resolve(err.code));
});
const server = http.createServer(async (req, res) => {
  res.end(JSON.stringify({
    read: Object.fromEntries(targets.read.map((f) => [f, read(f)])),
    write: Object.fromEntries(targets.write.map((f) => [f, write(f)])),
    internet: await dial('1.1.1.1', 443),
    hostListener: await dial('127.0.0.1', targets.hostPort),
    env: Object.keys(process.env).sort(),
    initEnv: fs.readFileSync('/proc/1/environ', 'utf-8'),
  }));
});
server.on('upgrade', (req, socket) => {
  const accept = crypto.createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
  socket.write(Buffer.from([0x81, 2, 0x68, 0x69]));
});
server.listen(Number(process.env.PORT), '127.0.0.1');
`;

function processesMentioning(marker: string): number[] {
  return fs
    .readdirSync('/proc')
    .filter((entry) => /^\d+$/.test(entry) && Number(entry) !== process.pid)
    .filter((pid) => {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf-8').includes(marker);
      } catch {
        return false;
      }
    })
    .map(Number);
}

describe.skipIf(!hasBwrap)('ModServerManager (skipped when bwrap is not installed)', () => {
  vi.setConfig({ testTimeout: 30_000 });
  let base: string;
  let home: string;
  let engyDir: string;
  let containerDir: string;
  let modDir: string;
  let tmpDir: string;
  let states: ModServerState[];
  let manager: ModServerManager;

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'em-')));
    home = path.join(base, 'home');
    engyDir = path.join(base, 'engy');
    containerDir = path.join(base, 'repo');
    modDir = path.join(containerDir, '.engy/mods/demo');
    tmpDir = path.join(base, 't');
    for (const dir of [home, engyDir, modDir, tmpDir]) fs.mkdirSync(dir, { recursive: true });
    vi.stubEnv('HOME', home);
    vi.stubEnv('ENGY_DIR', engyDir);
    vi.stubEnv('TMPDIR', tmpDir);
    states = [];
    manager = new ModServerManager({ onState: (s) => states.push(s), killGraceMs: 500 });
  });

  afterEach(async () => {
    await manager.stopAll();
    vi.unstubAllEnvs();
    fs.rmSync(base, { recursive: true, force: true });
  });

  function request(script: string, extra: Partial<ModServerStartRequest> = {}) {
    return {
      modId: 'mod-1',
      command: [process.execPath, '-e', script],
      modDir,
      containerDir,
      cwd: modDir,
      basePath: '/m/mod-1',
      write: [],
      read: [],
      ...extra,
    };
  }

  async function waitForStatus(status: ModServerState['status'], modId = 'mod-1') {
    await vi.waitFor(() => expect(manager.status(modId).status).toBe(status), { timeout: 20_000 });
    return manager.status(modId);
  }

  function socketDirs(): string[] {
    return fs.readdirSync(tmpDir).filter((name) => name.startsWith('engy-mod-sock-'));
  }

  async function expectNothingLeft(marker: string) {
    await vi.waitFor(() => expect(processesMentioning(marker)).toEqual([]), { timeout: 3000 });
    expect(socketDirs()).toEqual([]);
  }

  async function runProbe(
    targets: { read: string[]; write: string[] },
    extra: Partial<ModServerStartRequest> = {},
  ) {
    const host = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
    const hostPort = (host.address() as AddressInfo).port;
    fs.writeFileSync(path.join(modDir, 'targets.json'), JSON.stringify({ ...targets, hostPort }));
    try {
      await manager.start(request(PROBE_SERVER, extra));
      const { port } = await waitForStatus('running');
      const response = await fetch(`http://127.0.0.1:${port}/`);
      return { port, result: await response.json() };
    } finally {
      host.close();
    }
  }

  function seed(file: string): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'data');
    return file;
  }

  describe('sandbox', () => {
    it('[FR-MODS-420] should hide the home folder, the Engy folder, the network and Engy variables', async () => {
      vi.stubEnv('ENGY_DAEMON_SECRET', 'daemon-secret-value');
      vi.stubEnv('AUTH_SECRET', 'auth-secret-value');
      vi.stubEnv('GH_TOKEN', 'gh-token-value');
      const key = seed(path.join(home, '.ssh/id_rsa'));
      const note = seed(path.join(home, 'note.txt'));
      const token = seed(path.join(engyDir, 'auth-token'));
      const source = seed(path.join(containerDir, 'src/app.ts'));
      seed(path.join(containerDir, '.git/config'));

      const { result } = await runProbe({
        read: [key, note, token, source],
        write: [source, path.join(containerDir, '.git/config'), path.join(containerDir, 'new')],
      });

      expect(result.read).toEqual({
        [key]: 'ENOENT',
        [note]: 'ENOENT',
        [token]: 'ENOENT',
        [source]: 'ok',
      });
      expect(Object.values(result.write)).toEqual(['EROFS', 'EROFS', 'EROFS']);
      expect(fs.readFileSync(source, 'utf-8')).toBe('data');
      expect(result.internet).toBe('ENETUNREACH');
      expect(result.hostListener).toBe('ECONNREFUSED');
      expect(result.env.filter((name: string) => name.startsWith('ENGY_'))).toEqual([
        'ENGY_MOD_BASE_PATH',
      ]);
      expect(result.env).not.toContain('AUTH_SECRET');
      expect(result.env).not.toContain('GH_TOKEN');
      expect(result.initEnv).not.toMatch(/daemon-secret-value|auth-secret-value|gh-token-value/);
    });

    it('[FR-MODS-420] should allow writes to write folders and reads of read folders only', async () => {
      const assets = path.join(base, 'assets');
      const asset = seed(path.join(assets, 'a.wav'));

      const { result } = await runProbe(
        { read: [asset], write: [path.join(modDir, 'data/picks.json'), asset] },
        { write: ['data'], read: [assets] },
      );

      expect(result.read[asset]).toBe('ok');
      expect(Object.values(result.write)).toEqual(['ok', 'EROFS']);
      expect(fs.readFileSync(path.join(modDir, 'data/picks.json'), 'utf-8')).toBe('x');
    });

    it('[FR-MODS-420] should hide an Engy folder that is inside the folder of the mod', async () => {
      const inner = path.join(containerDir, 'web/.dev-engy');
      vi.stubEnv('ENGY_DIR', inner);
      const token = seed(path.join(inner, 'auth-token'));

      const { result } = await runProbe({ read: [token], write: [] });

      expect(result.read[token]).toBe('ENOENT');
    });

    it('[FR-MODS-420] should hide an Engy folder that is inside a read folder', async () => {
      const dev = path.join(base, 'dev');
      const inner = path.join(dev, 'web/.dev-engy');
      vi.stubEnv('ENGY_DIR', inner);
      const token = seed(path.join(inner, 'auth-token'));
      const other = seed(path.join(dev, 'other.txt'));

      const { result } = await runProbe({ read: [token, other], write: [] }, { read: [dev] });

      expect(result.read).toEqual({ [token]: 'ENOENT', [other]: 'ok' });
    });

    it('[FR-MODS-570] should give a global mod only its own folder in the Engy folder', async () => {
      containerDir = modDir = path.join(engyDir, 'mods/gallery');
      const page = seed(path.join(modDir, 'index.html'));
      const token = seed(path.join(engyDir, 'auth-token'));
      const otherMod = seed(path.join(engyDir, 'mods/other/server.py'));
      const picks = path.join(modDir, 'data/picks.json');

      const { result } = await runProbe(
        { read: [page, token, otherMod], write: [picks, page, otherMod] },
        { write: ['data'] },
      );

      expect(result.read).toEqual({ [page]: 'ok', [token]: 'ENOENT', [otherMod]: 'ENOENT' });
      expect(result.write[picks]).toBe('ok');
      expect(result.write[page]).toBe('EROFS');
      expect(fs.readFileSync(otherMod, 'utf-8')).toBe('data');
    });

    it('should keep a write folder writable inside a read folder', async () => {
      const { result } = await runProbe(
        { read: [], write: [path.join(modDir, 'data/x')] },
        { write: ['data'], read: [containerDir] },
      );

      expect(Object.values(result.write)).toEqual(['ok']);
    });

    it('[FR-MODS-410] should answer HTTP and WebSocket through the returned port', async () => {
      const { port } = await runProbe({ read: [], write: [] });
      const socket = new WebSocket(`ws://127.0.0.1:${port}/live`);

      const message = await new Promise((resolve, reject) => {
        socket.once('message', (data) => resolve(data.toString()));
        socket.once('error', reject);
      });
      socket.terminate();

      expect(message).toBe('hi');
    });

    it('should not give a symlink to the token in a write folder a target', async () => {
      const token = seed(path.join(engyDir, 'auth-token'));
      fs.mkdirSync(path.join(modDir, 'data'));
      fs.symlinkSync(token, path.join(modDir, 'data/t'));

      const { result } = await runProbe(
        { read: [path.join(modDir, 'data/t')], write: [] },
        { write: ['data'] },
      );

      expect(Object.values(result.read)).toEqual(['ENOENT']);
    });

    it('[FR-MODS-420] should bind only the file of a program in a project folder', async () => {
      const dev = path.join(base, 'dev');
      const neighbour = seed(path.join(dev, 'other/.env'));
      const tool = path.join(dev, 'tool.sh');
      fs.writeFileSync(tool, `#!/bin/sh\nexec ${process.execPath} "$@"\n`, { mode: 0o755 });

      const { result } = await runProbe(
        { read: [neighbour, tool], write: [] },
        { command: [tool, '-e', PROBE_SERVER] },
      );

      expect(result.read).toEqual({ [neighbour]: 'ENOENT', [tool]: 'ok' });
    });

    it('[FR-MODS-450] should fail and not run the server when bwrap is missing', async () => {
      manager = new ModServerManager({ onState: () => {}, bwrapPath: 'engy-no-bwrap' });
      const marker = path.join(modDir, 'ran');

      await manager.start(request(`require('node:fs').writeFileSync('ran', ''); ${LISTEN}`));

      const state = await waitForStatus('failed');
      expect(state.error).toContain('Install bubblewrap');
      expect(fs.existsSync(marker)).toBe(false);
      expect(socketDirs()).toEqual([]);
    });
  });

  describe('path checks', () => {
    function seedDir(relative: string): string {
      const dir = path.join(containerDir, relative);
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    }

    const refusals: [string, () => Partial<ModServerStartRequest>][] = [
      ['a cwd outside', () => ({ cwd: os.tmpdir() })],
      ['a mod folder outside', () => ({ modDir: home })],
      ['the home folder as the mod container', () => ({ containerDir: home })],
      ['a write outside', () => ({ write: ['../../../../out'] })],
      ['a write of the mod folder', () => ({ write: ['.'] })],
      ['a write of the whole container', () => ({ write: ['../../..'] })],
      ['a write of .engy', () => ({ write: ['../..'] })],
      ['a write into another mod', () => ({ write: ['../other'] })],
      [
        'a write into another mod outside .engy',
        () => ({ modDir: seedDir('mods/demo'), write: ['../other'] }),
      ],
      ['a write into .git', () => ({ write: ['../../../.git/hooks'] })],
      [
        'a write that contains .git',
        () => {
          seed(path.join(containerDir, 'vendor/lib/.git/config'));
          return { write: ['../../../vendor'] };
        },
      ],
      [
        'a write that contains a mod.json',
        () => {
          seed(path.join(containerDir, 'pack/inner/mod.json'));
          return { write: ['../../../pack'] };
        },
      ],
      ['a write of a mods folder', () => ({ write: ['../../../sub/mods'] })],
      [
        'a write that contains a mods folder',
        () => {
          seedDir('projects/p/mods');
          return { write: ['../../../projects'] };
        },
      ],
      [
        'a write of the projects of a workspace',
        () => {
          seed(path.join(containerDir, 'workspace.yaml'));
          return { write: ['../../../projects/new'] };
        },
      ],
      [
        'a mod container that holds the Engy secrets',
        () => {
          const workspace = path.join(engyDir, 'ws');
          seed(path.join(workspace, 'auth-token'));
          fs.mkdirSync(path.join(workspace, 'mods/demo'), { recursive: true });
          const modFolder = path.join(workspace, 'mods/demo');
          return { containerDir: workspace, modDir: modFolder, cwd: modFolder };
        },
      ],
      [
        'a command in a write folder',
        () => {
          const tool = path.join(modDir, 'data/tool.sh');
          fs.mkdirSync(path.dirname(tool));
          fs.writeFileSync(tool, '#!/bin/sh\n', { mode: 0o755 });
          return { write: ['data'], command: [tool] };
        },
      ],
      [
        'a command that goes through a symlink in a write folder',
        () => {
          fs.mkdirSync(path.join(modDir, 'data'));
          fs.symlinkSync(process.execPath, path.join(modDir, 'data/node'));
          fs.symlinkSync(path.join(modDir, 'data/node'), path.join(modDir, 'run'));
          return { write: ['data'], command: ['./run'] };
        },
      ],
      [
        'a write through a symlink to outside',
        () => {
          fs.symlinkSync(home, path.join(modDir, 'link'));
          return { write: ['link/data'] };
        },
      ],
      ['a read of the root', () => ({ read: ['/'] })],
      ['a read of the home folder', () => ({ read: ['~'] })],
      ['a read of a parent of the home folder', () => ({ read: [base] })],
      [
        'a read of ~/.ssh',
        () => {
          fs.mkdirSync(path.join(home, '.ssh'));
          return { read: ['~/.ssh'] };
        },
      ],
      [
        'a read that contains a secret folder',
        () => {
          fs.mkdirSync(path.join(home, '.local'));
          return { read: ['~/.local'] };
        },
      ],
      ['a read of the Engy folder', () => ({ read: [engyDir] })],
      [
        'a read inside the Engy folder',
        () => {
          fs.mkdirSync(path.join(engyDir, 'ws'));
          return { read: [path.join(engyDir, 'ws')] };
        },
      ],
      ['a read of host sockets', () => ({ read: ['/run'] })],
      ['a relative read', () => ({ read: ['../x'] })],
    ];

    it.each(refusals)('[FR-MODS-440] should refuse %s', async (_name, extra) => {
      const overrides = extra();

      await expect(manager.start(request(LISTEN, overrides))).rejects.toThrow(
        /Cannot start the mod server/,
      );
      expect(states).toEqual([]);
    });

    it('should create a missing write folder', async () => {
      const { write } = await resolveSandboxPaths(request(LISTEN, { write: ['cache/x'] }));

      expect(write).toEqual([path.join(modDir, 'cache/x')]);
      expect(fs.existsSync(write[0])).toBe(true);
    });
  });

  describe('start', () => {
    it('[FR-MODS-410] should replace ${PORT} and set PORT and ENGY_MOD_BASE_PATH', async () => {
      const script = `console.log(process.argv[1] === 'port=' + process.env.PORT, process.env.ENGY_MOD_BASE_PATH); ${LISTEN}`;

      await manager.start(
        request(script, { command: [process.execPath, '-e', script, 'port=${PORT}'] }),
      );
      await waitForStatus('running');

      await vi.waitFor(() => expect(manager.status('mod-1').log).toEqual(['true /m/mod-1']));
      expect(states.map((s) => s.status)).toEqual(['starting', 'running']);
    });

    it('[FR-MODS-470] should run one server when the same mod is started twice at once', async () => {
      const [first, second] = await Promise.all([
        manager.start(request(LISTEN)),
        manager.start(request(LISTEN)),
      ]);
      const running = await waitForStatus('running');

      expect([first.status, second.status]).toEqual(['starting', 'starting']);
      expect((await manager.start(request(LISTEN))).port).toBe(running.port);
      expect(states.filter((s) => s.status === 'starting')).toHaveLength(1);
    });

    it('[FR-MODS-460] should name the command when it is not found', async () => {
      await manager.start(request('', { command: ['engy-no-such-command'] }));

      const state = await waitForStatus('failed');
      expect(state.error).toContain('"engy-no-such-command" was not found');
    });

    it('[FR-MODS-460] should fail and end the server when the port never opens', async () => {
      manager = new ModServerManager({
        onState: () => {},
        startTimeoutMs: 500,
        killGraceMs: 500,
      });

      await manager.start(request(IDLE));

      const state = await waitForStatus('failed');
      expect(state.error).toContain('did not listen');
      expect(state.port).toBeNull();
      await expectNothingLeft(containerDir);
    });

    it('[FR-MODS-460] should report the exit code and end left children when the server exits', async () => {
      const script = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(IDLE)}, ${JSON.stringify(containerDir)}], { detached: true, stdio: 'inherit' });
        console.error('boom'); process.exit(3);`;

      await manager.start(request(script));

      const state = await waitForStatus('failed');
      expect(state.exitCode).toBe(3);
      expect(state.log).toContain('boom');
      await expectNothingLeft(containerDir);
    });

    it('[FR-MODS-470] should keep the last 500 lines and cut long lines', async () => {
      const script = `for (let i = 0; i < 600; i++) console.log('line ' + i);
        console.log('x'.repeat(10000)); process.stdout.write('tail');`;

      await manager.start(request(script));

      const { log } = await waitForStatus('failed');
      expect(log).toHaveLength(500);
      expect(log[0]).toBe('line 102');
      expect(log[498]).toBe('x'.repeat(2000));
      expect(log[499]).toBe('tail');
    });
  });

  describe('stop', () => {
    it('[FR-MODS-480] should let the server end on SIGTERM and leave nothing', async () => {
      const script = `process.on('SIGTERM', () => { console.log('bye'); process.exit(0); }); ${LISTEN}`;
      await manager.start(request(script));
      await waitForStatus('running');

      const state = await manager.stop('mod-1');

      expect(state.status).toBe('stopped');
      expect(state.port).toBeNull();
      expect(state.log).toContain('bye');
      await expectNothingLeft(containerDir);
    });

    it('[FR-MODS-480] should kill a server that ignores SIGTERM', async () => {
      await manager.start(request(`process.on('SIGTERM', () => {}); ${LISTEN}`));
      await waitForStatus('running');

      const state = await manager.stop('mod-1');

      expect(state.status).toBe('stopped');
      await expectNothingLeft(containerDir);
    });

    it('should not leave a server behind when stopped during start', async () => {
      const starting = manager.start(request(LISTEN));
      const stopped = await manager.stop('mod-1');
      await starting;

      expect(stopped.status).toBe('stopped');
      await expectNothingLeft(containerDir);
    });

    it('should return stopped for an unknown mod', async () => {
      expect((await manager.stop('nope')).status).toBe('stopped');
    });
  });

  describe('shutdown', () => {
    it('[FR-MODS-480] should stop the servers of every manager', async () => {
      const other = new ModServerManager({ onState: () => {} });
      await manager.start(request(LISTEN));
      await other.start(request(LISTEN, { modId: 'mod-2' }));

      await stopAllModServers();

      expect(manager.status('mod-1').status).toBe('stopped');
      expect(other.status('mod-2').status).toBe('stopped');
      await expectNothingLeft(containerDir);
    });

    it('[FR-MODS-480] should leave no process and no socket folder when the daemon exits', async () => {
      const daemonFile = path.join(base, 'daemon.mts');
      const managerPath = fileURLToPath(new URL('./manager.ts', import.meta.url));
      fs.writeFileSync(
        daemonFile,
        `import { ModServerManager } from ${JSON.stringify(managerPath)};
         const manager = new ModServerManager({ onState: (s) => {
           if (s.status === 'running') process.exit(0);
           if (s.status === 'failed') process.exit(1);
         } });
         await manager.start(${JSON.stringify(request(LISTEN))});`,
      );

      const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
      const daemon = spawn(process.execPath, ['--import', tsx, daemonFile], { stdio: 'inherit' });
      const code = await new Promise((resolve) => daemon.once('exit', resolve));

      expect(code).toBe(0);
      await expectNothingLeft(containerDir);
    });
  });
});
