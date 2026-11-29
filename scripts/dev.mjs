import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import getPort from 'get-port';
import daemonHostModule from './daemon-host.cjs';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

// .dev.env is already loaded by dotenv-cli (see the root `dev` script).
// Always pick a free port (honouring PORT only when it is explicitly set),
// then hand the same port to both web (PORT) and client (ENGY_SERVER_URL).
const port = await getPort(process.env.PORT ? { port: parseInt(process.env.PORT, 10) } : undefined);

const host = daemonHostModule.daemonHost(process.env.ENGY_BIND_HOST);

console.log(`[dev] web + client running on http://${host}:${port}`);

// The daemon spawns agents, so it must not inherit the GitHub token. The web
// dev script loads ../.dev.env itself (--env-file-if-exists), which is how web gets it.
const { ENGY_GITHUB_TOKEN: _githubToken, ...inheritedEnv } = process.env;

// .dev.env is optional, and an unset ENGY_DIR means the prod data dir. web and
// client run in different package dirs, so a relative ENGY_DIR would give each
// its own data dir.
const engyDir = path.resolve(webDir, process.env.ENGY_DIR || '.dev-engy');

// shell:true so Windows resolves the `turbo.cmd` shim — a bare spawn('turbo')
// can't exec a .cmd by name and throws ENOENT on Windows. The command is passed
// as a single string (not an args array) to avoid Node's DEP0190 warning under
// shell:true; the arguments are static, so there is no injection risk.
const child = spawn('turbo run dev', {
  stdio: 'inherit',
  shell: true,
  env: {
    ...inheritedEnv,
    ENGY_DIR: engyDir,
    PORT: String(port),
    ENGY_SERVER_URL: `http://${host}:${port}`,
  },
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
