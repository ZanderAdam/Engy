import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import getPort from 'get-port';
import daemonHostModule from './daemon-host.cjs';
import { resolveDevEnv } from './dev-env.mjs';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.join(repoRoot, 'web');

const devEnvPath = path.join(repoRoot, '.dev.env');
const devEnvFile = existsSync(devEnvPath) ? parseEnv(readFileSync(devEnvPath, 'utf8')) : {};
const env = resolveDevEnv(process.env, devEnvFile);

// Always pick a free port (honouring PORT only when it is explicitly set),
// then hand the same port to both web (PORT) and client (ENGY_SERVER_URL).
const port = await getPort(env.PORT ? { port: parseInt(env.PORT, 10) } : undefined);

const modsPort = await getPort(
  env.ENGY_MODS_PORT ? { port: parseInt(env.ENGY_MODS_PORT, 10) } : { exclude: [port] },
);

const host = daemonHostModule.daemonHost(env.ENGY_BIND_HOST);

console.log(`[dev] web + client running on http://${host}:${port}`);

// .dev.env is optional, and an unset ENGY_DIR means the prod data dir. web and
// client run in different package dirs, so a relative ENGY_DIR would give each
// its own data dir.
const engyDir = path.resolve(webDir, env.ENGY_DIR || '.dev-engy');

// shell:true so Windows resolves the `turbo.cmd` shim — a bare spawn('turbo')
// can't exec a .cmd by name and throws ENOENT on Windows. The command is passed
// as a single string (not an args array) to avoid Node's DEP0190 warning under
// shell:true; the arguments are static, so there is no injection risk.
const child = spawn('turbo run dev', {
  stdio: 'inherit',
  shell: true,
  env: {
    ...env,
    ENGY_DIR: engyDir,
    PORT: String(port),
    ENGY_MODS_PORT: String(modsPort),
    ENGY_SERVER_URL: `http://${host}:${port}`,
  },
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
