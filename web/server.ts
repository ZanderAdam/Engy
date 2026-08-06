import { createServer } from 'node:http';
import next from 'next';
import { getAppState } from './src/server/trpc/context';
import { createWebSocketServer } from './src/server/ws/server';
import {
  createTerminalWebSocketServer,
  createTerminalRelayWebSocketServer,
} from './src/server/ws/terminal-server';
import { createEventsWebSocketServer } from './src/server/ws/events-server';
import { broadcastTerminalSessionsChange } from './src/server/ws/broadcast';
import { listTerminalSessions } from './src/server/ws/terminal-session-list';
import { loadPersistedTerminalSessions } from './src/server/ws/terminal-session-store';
import { attachMCP, isMcpPath } from './src/server/mcp/index';
import { runMigrations, runPostMigrationBackfills } from './src/server/db/migrate';
import { startPrPoller, stopPrPoller } from './src/server/pr/poller';
import {
  getNetworkConfig,
  isRequestAuthorized,
  isDaemonPeerAllowed,
  hasBrowserOrigin,
} from './src/server/lib/network-config';
import {
  assertLoginPostureCoherent,
  getLoginMode,
  getSessionSecret,
} from './src/server/lib/login-config';
import { applyEnvPasswordOverride } from './src/server/lib/user-account';

const dev = process.env.NODE_ENV !== 'production';
const port = parseInt(process.env.PORT || '3000', 10);

// Each endpoint accepts only one type of client. Add every new WS path here:
// a path that is absent gets the token gate only.
const WS_CLIENT_TYPE: Record<string, 'daemon' | 'browser'> = {
  '/ws': 'daemon',
  '/ws/terminal-relay': 'daemon',
  '/ws/terminal': 'browser',
  '/ws/events': 'browser',
};

// Resolve the auth posture up front — getNetworkConfig() throws (refuses to
// start) when the server is bound beyond loopback with authentication disabled,
// and getLoginMode() throws on an invalid ENGY_LOGIN_MODE.
const netConfig = getNetworkConfig();
const loginMode = getLoginMode();
assertLoginPostureCoherent();

// Resolve the cookie-signing secret at boot so an unwritable ENGY_DIR fails
// here rather than as a 500 on the first sign-in attempt.
if (loginMode === 'password') getSessionSecret();

if (loginMode === 'none' && process.env.ENGY_LOGIN_PASSWORD?.trim()) {
  console.warn(
    `[auth] ENGY_LOGIN_PASSWORD is set but ENGY_LOGIN_MODE is not 'password' — no login screen ` +
      `will be shown and the password is ignored.`,
  );
}

const RENAME_MAX_BODY_BYTES = 8_192;

const app = next({ dev });
const handle = app.getRequestHandler();

app.prepare().then(async () => {
  runMigrations();
  runPostMigrationBackfills().catch((err) =>
    console.error('[db] Post-migration backfills failed:', err),
  );

  // Awaited before the first request can be served, so a password reset from
  // the environment can never race a sign-in against the stale credential.
  if (loginMode === 'password') await applyEnvPasswordOverride();

  const state = getAppState();

  // Restore terminal session meta persisted by the previous server process so
  // sessions surviving on the daemon stay listed and reattachable. The daemon's
  // first sync validates the restored entries and purges dead ones.
  loadPersistedTerminalSessions(state);

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    // Gate the raw terminal HTTP endpoints behind the same auth as the rest of
    // the app. Next.js pages and the MCP transport run their own paths below.
    if (url.pathname.startsWith('/api/terminal/') && !isRequestAuthorized(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    // Terminal session list endpoint — returns persisted sessions filtered by
    // scope, or every session when `all=1` (the command center's global view).
    if (req.method === 'GET' && url.pathname === '/api/terminal/sessions') {
      const sessions = listTerminalSessions(state, {
        all: url.searchParams.get('all') === '1',
        groupKey: url.searchParams.get('groupKey'),
        scopeType: url.searchParams.get('scopeType') ?? '',
        scopeLabel: url.searchParams.get('scopeLabel') ?? '',
      });

      if (dev) {
        console.log(`[terminal] GET /api/terminal/sessions → returning ${sessions.length} sessions (total meta: ${state.terminalSessionMeta.size})`);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sessions }));
      return;
    }

    // Per-project terminal activity snapshot — initial hydration for the
    // per-project badges. Returns every project-scoped session's current state;
    // live updates arrive via the TERMINAL_ACTIVITY_CHANGE broadcast.
    if (req.method === 'GET' && url.pathname === '/api/terminal/activity') {
      const sessions = Array.from(state.terminalSessionMeta.entries())
        .filter(([, m]) => m.projectSlug != null)
        .map(([sessionId, m]) => ({
          sessionId,
          projectSlug: m.projectSlug,
          state: m.activityState ?? 'idle',
        }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sessions }));
      return;
    }

    // Terminal session rename endpoint
    if (req.method === 'POST' && url.pathname === '/api/terminal/sessions/rename') {
      if (!(req.headers['content-type'] ?? '').includes('application/json')) {
        res.writeHead(415, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Content-Type must be application/json' }));
        return;
      }
      let body = '';
      let aborted = false;
      req.on('data', (chunk: Buffer) => {
        if (aborted) return;
        if (body.length + chunk.length > RENAME_MAX_BODY_BYTES) {
          aborted = true;
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Request body too large' }));
          req.destroy();
          return;
        }
        body += chunk.toString();
      });
      req.on('end', () => {
        if (aborted) return;
        try {
          const { sessionId, newLabel } = JSON.parse(body) as { sessionId: string; newLabel: string };
          if (typeof sessionId !== 'string' || !sessionId || typeof newLabel !== 'string' || !newLabel.trim()) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'sessionId and newLabel are required strings' }));
            return;
          }
          const meta = state.terminalSessionMeta.get(sessionId);
          if (!meta) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Session not found' }));
            return;
          }
          meta.scopeLabel = newLabel;
          broadcastTerminalSessionsChange('renamed', sessionId, meta.groupKey, newLabel);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid request body' }));
        }
      });
      return;
    }

    // /mcp and per-session /mcp/<token> are handled by the MCP transport (attachMCP).
    if (isMcpPath(url.pathname)) return;

    handle(req, res);
  });

  const wss = createWebSocketServer(state);
  const terminalWss = createTerminalWebSocketServer(state);
  const terminalRelayWss = createTerminalRelayWebSocketServer(state);
  const eventsWss = createEventsWebSocketServer(state);
  const nextUpgrade = app.getUpgradeHandler();

  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    // Every Engy WS endpoint lives at /ws or under /ws/. A prefix match ensures a
    // future sub-path can't be added without inheriting the auth gate. Next.js HMR
    // upgrades use /_next/webpack-hmr, so this never shadows them.
    const isEngyWsPath = pathname === '/ws' || pathname.startsWith('/ws/');

    // Authenticate every Engy WS endpoint before upgrading. Rejecting here (not
    // in the connection handler) means an unauthorized peer never gets a socket.
    // Browsers cannot forge the token (it is not a cookie), so this also closes
    // cross-site WebSocket hijacking. Next.js HMR sockets pass through untouched.
    if (isEngyWsPath && !isRequestAuthorized(req)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    // The token does not identify the type of client. Each endpoint accepts
    // only one type. Thus each type gets a different additional check.
    const clientType = WS_CLIENT_TYPE[pathname];
    const failsPeerCheck =
      clientType === 'daemon' && !isDaemonPeerAllowed(req.socket.remoteAddress);
    const failsOriginCheck = clientType === 'browser' && !hasBrowserOrigin(req);
    if (failsPeerCheck || failsOriginCheck) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    if (pathname === '/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } else if (pathname === '/ws/terminal') {
      terminalWss.handleUpgrade(req, socket, head, (ws) => {
        terminalWss.emit('connection', ws, req);
      });
    } else if (pathname === '/ws/terminal-relay') {
      terminalRelayWss.handleUpgrade(req, socket, head, (ws) => {
        terminalRelayWss.emit('connection', ws, req);
      });
    } else if (pathname === '/ws/events') {
      eventsWss.handleUpgrade(req, socket, head, (ws) => {
        eventsWss.emit('connection', ws, req);
      });
    } else {
      nextUpgrade(req, socket, head);
    }
  });

  attachMCP(server);
  startPrPoller(state);

  server.on('close', () => stopPrPoller(state));

  server.listen(port, netConfig.bindHost, () => {
    console.log(
      `> Ready on http://${netConfig.bindHost}:${port} ` +
        `(auth: ${netConfig.authMode}, login: ${loginMode}` +
        `${netConfig.isLoopbackBind ? ', loopback' : ', exposed'})`,
    );
  });
});
