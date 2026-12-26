import { createServer } from 'node:http';
import path from 'node:path';
import next from 'next';
import { getAppState } from './src/server/trpc/context';
import { getEngyDir } from './src/server/db/client';
import { createWebSocketServer } from './src/server/ws/server';
import {
  createTerminalWebSocketServer,
  createTerminalRelayWebSocketServer,
} from './src/server/ws/terminal-server';
import { createEventsWebSocketServer } from './src/server/ws/events-server';
import {
  createVoiceWebSocketServer,
  isVoiceEnabledForWorkspace,
  isTtsEnabledForWorkspace,
} from './src/server/ws/voice-server';
import { broadcastTerminalSessionsChange } from './src/server/ws/broadcast';
import { listProjectActivity, listTerminalSessions } from './src/server/ws/terminal-session-list';
import { handleTerminalRailGroupRequest } from './src/server/ws/terminal-rail-group';
import {
  loadPersistedTerminalSessions,
  persistTerminalSession,
} from './src/server/ws/terminal-session-store';
import { attachMCP, isMcpPath } from './src/server/mcp/index';
import { handleGameFeedbackRequest, isGameFeedbackPath } from './src/server/game-feedback/http';
import { handleMediaRequest, isMediaPath } from './src/server/media/http';
import { requeueFeedback } from './src/server/game-feedback/delivery';
import { isHookPath, handleHookRequest, readBody } from './src/server/hooks/index';
import {
  rejectDaemonUpgradeWithOrigin,
  rejectDisallowedHttpHost,
  rejectDisallowedUpgradeHost,
} from './src/server/lib/host-gate';
import { isDaemonUpgrade } from './src/server/lib/daemon-secret';
import { flushIdleSession } from './src/server/hooks/activity';
import { runMigrations, runPostMigrationBackfills } from './src/server/db/migrate';
import { startPrPoller, stopPrPoller } from './src/server/pr/poller';
import { startNotificationsPoller } from './src/server/inbox/notifications-poller';
import { refreshGithubStatus } from './src/server/github/viewer';
import { seedUsagePricing } from './src/server/usage/pricing';
import {
  getNetworkConfig,
  isRequestAuthorized,
  isRawEndpointDenied,
  isWildcardBind,
  isDaemonPeerAllowed,
  hasBrowserOrigin,
  getModsPort,
} from './src/server/lib/network-config';
import { startModHost } from './src/server/mods/host';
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
  '/ws/voice': 'browser',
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

// Next adds an upgrade listener (HMR) to `httpServer`, else to the first request's server. It
// ends every upgrade a page matches, and the catch-all page matches /ws/*.
const nextUpgradeServer = createServer();
const app = next({ dev, httpServer: nextUpgradeServer });
const handle = app.getRequestHandler();

app.prepare().then(async () => {
  runMigrations();
  runPostMigrationBackfills().catch((err) =>
    console.error('[db] Post-migration backfills failed:', err),
  );
  seedUsagePricing();

  // Awaited before the first request can be served, so a password reset from
  // the environment can never race a sign-in against the stale credential.
  if (loginMode === 'password') await applyEnvPasswordOverride();

  const state = getAppState();
  state.deliveryRetryFlush = flushIdleSession;
  state.onTerminalLost = requeueFeedback;

  // Restore terminal session meta persisted by the previous server process so
  // sessions surviving on the daemon stay listed and reattachable. The daemon's
  // first sync validates the restored entries and purges dead ones.
  loadPersistedTerminalSessions(state);

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');

    // /mcp and /hooks run their own Host check, which also admits devcontainer agents.
    const checksOwnHost = isMcpPath(url.pathname) || isHookPath(url.pathname);
    if (!checksOwnHost && rejectDisallowedHttpHost(req, res)) return;

    // Checks a game token of its own; no other Engy credential applies.
    if (isGameFeedbackPath(url.pathname)) {
      handleGameFeedbackRequest(state, req, res);
      return;
    }

    // Does its own auth; no other gate applies.
    if (isMediaPath(url.pathname)) {
      void handleMediaRequest(state, req, res);
      return;
    }

    // MCP clients look for OAuth metadata here after a 401. The catch-all page would answer
    // 200 with HTML, which they report as a parse error instead of an auth error.
    if (url.pathname.startsWith('/.well-known/')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    // Next.js pages and the MCP transport run their own auth checks.
    if (isRawEndpointDenied(url.pathname, req, (id) => state.terminalSessionMeta.has(id))) {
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
        console.log(
          `[terminal] GET /api/terminal/sessions → returning ${sessions.length} sessions (total meta: ${state.terminalSessionMeta.size})`,
        );
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sessions }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/voice/speak') {
      const workspace = url.searchParams.get('workspace');
      const text = url.searchParams.get('text') ?? '';
      const voice = url.searchParams.get('voice');
      if (!isTtsEnabledForWorkspace(workspace)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Spoken replies are not enabled for this workspace.' }));
        return;
      }
      if (!text.trim()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Nothing to speak.' }));
        return;
      }
      // Dynamic: a static import would load the native sherpa addon on every
      // server boot, including for workspaces that never turn voice on.
      void import('./src/server/voice/tts')
        .then(async (m) => {
          const wav = await m.synthesize(text, voice);
          res.writeHead(200, {
            'Content-Type': 'audio/wav',
            'Content-Length': String(wav.length),
            'Cache-Control': 'private, max-age=3600',
          });
          res.end(wav);
        })
        .catch((err: unknown) => {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ error: err instanceof Error ? err.message : 'Synthesis failed.' }),
          );
        });
      return;
    }

    // Initial hydration for the per-project badges; live updates arrive via the
    // TERMINAL_ACTIVITY_CHANGE broadcast.
    if (req.method === 'GET' && url.pathname === '/api/terminal/activity') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sessions: listProjectActivity(state) }));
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
          const { sessionId, newLabel } = JSON.parse(body) as {
            sessionId: string;
            newLabel: string;
          };
          if (
            typeof sessionId !== 'string' ||
            !sessionId ||
            typeof newLabel !== 'string' ||
            !newLabel.trim()
          ) {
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
          meta.renamedLabel = newLabel;
          persistTerminalSession(sessionId, meta);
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

    if (req.method === 'POST' && url.pathname === '/api/terminal/sessions/group') {
      readBody(req, res, (body) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid request body' }));
          return;
        }
        const result = handleTerminalRailGroupRequest(state, parsed);
        res.writeHead(result.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result.body));
      });
      return;
    }

    // Claude Code lifecycle hook POSTs — /hooks/<terminalSessionId>. Mounted
    // above /mcp: both are token-in-path routes handled directly on this
    // server, ahead of Next's handler.
    if (isHookPath(url.pathname)) {
      handleHookRequest(state, req, res);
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
  const voiceWss = createVoiceWebSocketServer();

  server.on('upgrade', (req, socket, head) => {
    if (rejectDisallowedUpgradeHost(req, socket)) return;

    const upgradeUrl = new URL(req.url ?? '/', 'http://localhost');
    const { pathname } = upgradeUrl;
    // Every Engy WS endpoint lives at /ws or under /ws/. A prefix match ensures a
    // future sub-path can't be added without inheriting the auth gate. Next.js HMR
    // upgrades use /_next/hmr, so this never shadows them.
    const isEngyWsPath = pathname === '/ws' || pathname.startsWith('/ws/');

    // Rejecting before the upgrade means an unauthorized peer never gets a socket.
    // Browsers cannot forge the token (it is not a cookie), so this also closes
    // cross-site WebSocket hijacking. The daemon sockets skip the token: they
    // authenticate with the daemon-secret handshake after the upgrade.
    const offersDaemonSubprotocol =
      WS_CLIENT_TYPE[pathname] === 'daemon' &&
      isDaemonUpgrade(req.headers['sec-websocket-protocol']);
    if (offersDaemonSubprotocol && rejectDaemonUpgradeWithOrigin(req, socket)) return;
    if (isEngyWsPath && !offersDaemonSubprotocol && !isRequestAuthorized(req)) {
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
    } else if (pathname === '/ws/voice') {
      // Denying here is what keeps voice a true no-op when off: nothing
      // downstream — recognizer, VAD, model download — is ever constructed.
      if (!isVoiceEnabledForWorkspace(upgradeUrl.searchParams.get('workspace'))) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      voiceWss.handleUpgrade(req, socket, head, (ws) => {
        voiceWss.emit('connection', ws, req);
      });
    } else if (nextUpgradeServer.listenerCount('upgrade') > 0) {
      nextUpgradeServer.emit('upgrade', req, socket, head);
    } else {
      // Next adds its listener on its first request. A handshake left pending until then would
      // block every other WebSocket handshake the browser makes to this host.
      socket.destroy();
    }
  });

  attachMCP(server);
  void refreshGithubStatus(state).then((status) => {
    if (status.available) console.log(`> GitHub: signed in as ${status.login}`);
    else console.warn(`> GitHub unavailable: ${status.message}`);
  });
  startPrPoller(state);
  const stopNotificationsPoller = startNotificationsPoller(state);

  server.on('close', () => {
    stopPrPoller(state);
    stopNotificationsPoller();
  });

  server.listen(port, netConfig.bindHost, () => {
    const modHost = startModHost(state, { port: getModsPort(), bindHost: netConfig.bindHost });
    server.on('close', () => modHost.close());

    // A password override at start can rotate the token after netConfig was read.
    const liveConfig = getNetworkConfig();
    console.log(
      `> Ready on http://${liveConfig.bindHost}:${port} ` +
        `(auth: ${liveConfig.authMode}, login: ${loginMode}` +
        `${liveConfig.isLoopbackBind ? ', loopback' : ', exposed'})`,
    );
    if (liveConfig.token && loginMode === 'none') {
      const openHost =
        liveConfig.isLoopbackBind || isWildcardBind(liveConfig.bindHost)
          ? 'localhost'
          : liveConfig.bindHost;
      const hostPart = openHost.includes(':') ? `[${openHost}]` : openHost;
      // A production log file (PM2) can be readable by other local users.
      const token =
        dev || process.stdout.isTTY
          ? liveConfig.token
          : `<token from ${path.join(getEngyDir(), 'auth-token')} or ENGY_AUTH_TOKEN>`;
      console.log(`> Open once to sign in: http://${hostPart}:${port}/?token=${token}`);
    }
  });
});
