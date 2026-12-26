// PM2 process definitions for production (`pnpm start`).
//
// Two independently-managed processes under one PM2 daemon so the web server can
// be cycled on demand (`pnpm cycle-web`) without bouncing the client daemon — the
// daemon keeps its terminal/agent sessions alive and auto-reconnects over WS when
// web comes back up.
//
// `.env.example` lists the environment variables.
const path = require('node:path');
const { daemonHost } = require('./scripts/daemon-host.cjs');

const PORT = process.env.PORT || '3000';
const ENGY_SERVER_URL =
  process.env.ENGY_SERVER_URL || `http://${daemonHost(process.env.ENGY_BIND_HOST)}:${PORT}`;

// Forward ENGY_DIR only when set, so PM2 never injects the literal string
// "undefined" (which would defeat each process's own default resolution).
const dataDir = process.env.ENGY_DIR ? { ENGY_DIR: process.env.ENGY_DIR } : {};

// A PM2 restart refreshes only the variables declared in `env`, so a web setting
// missing here keeps its old value after `pnpm cycle-web`. ENGY_DAEMON_SECRET
// and ENGY_BIND_HOST are left out because the daemon must get a new value too.
const webSettings = Object.fromEntries(
  [
    'ENGY_MODS_PORT',
    'ENGY_MODS_URL',
    'ENGY_GITHUB_TOKEN',
    'ENGY_AUTH_MODE',
    'ENGY_AUTH_TOKEN',
    'ENGY_ALLOWED_ORIGINS',
    'ENGY_DAEMON_REMOTE',
    'ENGY_LOGIN_MODE',
    'ENGY_LOGIN_USER',
    'ENGY_LOGIN_PASSWORD',
    'AUTH_SECRET',
  ]
    .filter((name) => process.env[name])
    .map((name) => [name, process.env[name]]),
);

module.exports = {
  apps: [
    {
      name: 'engy-web',
      cwd: path.join(__dirname, 'web'),
      script: 'dist-server/server.mjs',
      env: { ...dataDir, ...webSettings, NODE_ENV: 'production', PORT },
    },
    {
      name: 'engy-client',
      cwd: path.join(__dirname, 'client'),
      script: 'dist/index.js',
      // PM2 merges the `pm2 start` env into each app; blank the token so agents never see it.
      env: { ...dataDir, ENGY_SERVER_URL, ENGY_GITHUB_TOKEN: '' },
    },
  ],
};
