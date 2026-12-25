import pty from 'node-pty';
// @xterm/headless ships a UMD bundle whose named exports Node's ESM loader
// cannot detect — Terminal is only reachable via the default (module.exports).
import headless from '@xterm/headless';
import type { ITerminalAddon } from '@xterm/headless';
import { SerializeAddon } from '@xterm/addon-serialize';
import type { TerminalActivityState, TerminalReconnectedEvent } from '@engy/common';
import type { BranchWatcher } from '../git/branch-watch.js';
import { assertCoderWorkspaceName } from '../container/coder-manager.js';
import { devcontainerConfigPath } from '../container/config-generator.js';
import { SessionManager } from './session-manager.js';
import { createTerminalActivityParser, type TerminalActivityParser } from './activity-parse.js';
import { createActivityTracker } from './activity-tracker.js';
import type { PersistentSession } from './types.js';
import { SGR_MOUSE_ON, trackSgrMouse } from './sgr-mouse.js';

const { Terminal: HeadlessTerminal } = headless;

const SIGTERM_TIMEOUT_MS = 3_000;
// Matches the browser xterm's scrollback (terminal.tsx) so a snapshot resync
// restores the same history depth the browser would have accumulated live.
const SCROLLBACK_LINES = 10_000;
// How much of that mirror a reconnect snapshot carries. Every attached browser
// parses the snapshot in one write, and a resync of a dozen sessions lands at
// once after a refresh, so the wire and parse cost is bounded here rather than
// at the full mirror depth. A full-screen program's frames never land in this
// buffer — they live in the alternate screen, which the serializer appends on
// its own — so the lines counted here are history worth restoring.
const SNAPSHOT_SCROLLBACK_LINES = 5_000;
// Blocks unsandboxed execution on host for any agent CLI: Claude Code's
// --dangerously-skip-permissions and Codex's --dangerously-bypass-approvals-and-sandbox.
const DANGEROUS_FLAG_RE =
  /(?:^|[\s'"])--dangerously-(?:skip-permissions|bypass-approvals-and-sandbox)(?:[\s'"]|$)/;
const ADD_DIR_CLAUDE_MD_ENV = 'CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD';
const MCP_TOKEN_ENV = 'ENGY_MCP_TOKEN';
const MCP_URL_ENV = 'ENGY_MCP_URL';
const HOOK_URL_ENV = 'ENGY_HOOK_URL';
// A private OSC that runThenShell prints when the agent command ends.
const AGENT_EXIT_OSC = 7717;
const AGENT_EXIT_PAYLOAD = 'agent-exit';
const AGENT_EXIT_PRINTF = `printf '\\033]${AGENT_EXIT_OSC};${AGENT_EXIT_PAYLOAD}\\007'`;

// Activity detection timings — mirror the browser tracker (terminal.tsx).
const ACTIVITY_DEBOUNCE_MS = 3_000;
const ACTIVITY_SUPPRESS_MS = 3_000;
const RESIZE_SUPPRESS_MS = 1_000;

function hostEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('ENGY_') && key !== 'AUTH_SECRET',
    ),
  );
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

// Typing the command into the PTY races shell init: a startup prompt
// (e.g. oh-my-zsh's update [Y/n]) consumes the first typed bytes.
function runThenShell(command: string | undefined, shell: string): string {
  const exec = `exec ${shellQuote(shell)}`;
  return command ? `${command}\n${AGENT_EXIT_PRINTF}\n${exec}` : exec;
}

interface SessionActivity {
  parser: TerminalActivityParser;
  tracker: ReturnType<typeof createActivityTracker>;
}

interface SpawnOptions {
  sessionId: string;
  workingDir: string;
  cols: number;
  rows: number;
  command?: string;
  containerWorkspaceFolder?: string;
  coderWorkspace?: string;
  serverPort?: number;
  agentToken?: string;
  mcpUrl?: string;
  hookUrl?: string;
}

export class TerminalManager {
  private readonly sessions: SessionManager;
  private readonly activity = new Map<string, SessionActivity>();
  private sendToServer: ((msg: string) => void) | null = null;
  private branchWatcher: BranchWatcher | null = null;

  constructor(sessions: SessionManager = new SessionManager()) {
    this.sessions = sessions;
    this.sessions.setExpireCallback((sessionId) => {
      this.sendToServer?.(JSON.stringify({ t: 'exit', sessionId, exitCode: -1 }));
      this.disposeSession(sessionId, this.sessions.get(sessionId));
    });
  }

  // Tear down a session's screen mirror and activity tracker. Safe to call
  // multiple times and for unknown ids — covers every removal path (exit,
  // replace, kill, expire) since the onExit respawn guard skips its own
  // cleanup when a session was already removed (kill/expire delete it first).
  private disposeSession(sessionId: string, session: PersistentSession | undefined): void {
    session?.screen.dispose();
    this.activity.get(sessionId)?.tracker.dispose();
    this.activity.delete(sessionId);
    this.branchWatcher?.unwatch(sessionId);
  }

  setSendCallback(cb: (msg: string) => void): void {
    this.sendToServer = cb;
  }

  setBranchWatcher(watcher: BranchWatcher): void {
    this.branchWatcher = watcher;
  }

  /**
   * Re-point a session's branch watch at a new directory. The PTY's own cwd is
   * left alone — this only follows where the agent says it is working, so a
   * respawn still starts in the directory the session was spawned in.
   * `BranchWatcher.watch` unwatches the previous registration itself.
   */
  rewatchBranch(sessionId: string, workingDir: string): void {
    if (!this.sessions.get(sessionId)) return;
    void this.branchWatcher
      ?.watch(sessionId, workingDir)
      .catch((err) =>
        console.warn(`[terminal] branch rewatch failed for session ${sessionId}:`, err),
      );
  }

  spawn(opts: SpawnOptions): void {
    const { sessionId, workingDir, cols, rows, command, containerWorkspaceFolder } = opts;

    // SECURITY: Never allow permission-bypass flags on host
    const isIsolated = !!containerWorkspaceFolder || !!opts.coderWorkspace;
    if (!isIsolated && command && DANGEROUS_FLAG_RE.test(command)) {
      console.error(
        `[terminal] SECURITY: Blocked permission-bypass flag on host for session ${sessionId}`,
      );
      this.sendToServer?.(JSON.stringify({ t: 'exit', sessionId, exitCode: 1 }));
      return;
    }
    if (opts.coderWorkspace) {
      try {
        assertCoderWorkspaceName(opts.coderWorkspace);
      } catch (err) {
        console.error(`[terminal] SECURITY: ${(err as Error).message} (session ${sessionId})`);
        this.sendToServer?.(JSON.stringify({ t: 'exit', sessionId, exitCode: 1 }));
        return;
      }
    }

    console.log(
      `[terminal] Spawning session ${sessionId}: cwd=${workingDir} cols=${cols} rows=${rows} command=${command ?? '(shell)'}`,
    );
    console.log(
      `[terminal] Active sessions: [${this.sessions
        .all()
        .map((s) => s.sessionId)
        .join(', ')}]`,
    );

    if (opts.coderWorkspace) {
      this.spawnInCoder(opts);
    } else if (containerWorkspaceFolder) {
      this.spawnInContainer(opts);
    } else {
      this.spawnLocal(opts);
    }
  }

  /**
   * The per-session agent token rides the session env, never the command: the
   * command is persisted with the session and written to the daemon log.
   * Devcontainer and coder sessions still carry it in the local
   * `--remote-env` / `-e` argv. The master token never reaches a session.
   */
  private sessionEnv(opts: SpawnOptions): Record<string, string> {
    const env: Record<string, string> = { [ADD_DIR_CLAUDE_MD_ENV]: '1' };
    if (opts.agentToken) env[MCP_TOKEN_ENV] = opts.agentToken;
    if (opts.mcpUrl) env[MCP_URL_ENV] = opts.mcpUrl;
    if (opts.hookUrl) env[HOOK_URL_ENV] = opts.hookUrl;
    return env;
  }

  private envFlags(opts: SpawnOptions, flag: string): string[] {
    return Object.entries(this.sessionEnv(opts)).flatMap(([key, value]) => [
      flag,
      `${key}=${value}`,
    ]);
  }

  private spawnInContainer(opts: SpawnOptions): void {
    const { workingDir, command, containerWorkspaceFolder: folder = '' } = opts;
    this.spawnPty(opts, 'devcontainer', [
      'exec',
      '--workspace-folder',
      folder,
      '--config',
      devcontainerConfigPath(folder),
      ...this.envFlags(opts, '--remote-env'),
      '/bin/bash',
      '-i',
      '-c',
      `cd ${shellQuote(workingDir)} && ${runThenShell(command, '/bin/bash')}`,
    ]);
  }

  private spawnInCoder(opts: SpawnOptions): void {
    const { workingDir, command, coderWorkspace: workspace = '', serverPort } = opts;
    const sshArgs: string[] = ['ssh', '--no-wait', ...this.envFlags(opts, '-e')];
    if (serverPort) {
      sshArgs.push('-R', `${serverPort}:localhost:${serverPort}`);
    }
    const shellCmd = `cd ${shellQuote(workingDir)} && ${runThenShell(command, '/bin/bash')}`;
    sshArgs.push(workspace, '--', '/bin/bash', '-c', shellCmd);
    this.spawnPty(opts, 'coder', sshArgs);
  }

  private spawnLocal(opts: SpawnOptions): void {
    const shell = process.env.SHELL ?? '/bin/bash';
    const args = opts.command ? ['-i', '-c', runThenShell(opts.command, shell)] : [];
    this.spawnPty(opts, shell, args, opts.workingDir);
  }

  private spawnPty(opts: SpawnOptions, cmd: string, args: string[], cwd?: string): void {
    const { sessionId, workingDir, cols, rows, command } = opts;

    let ptyProcess: ReturnType<typeof pty.spawn>;
    try {
      ptyProcess = pty.spawn(cmd, args, {
        name: 'xterm-256color',
        cols,
        rows,
        ...(cwd ? { cwd } : {}),
        env: { ...hostEnv(), ...this.sessionEnv(opts) },
        handleFlowControl: true,
      });
    } catch (err) {
      this.sendToServer?.(JSON.stringify({ t: 'exit', sessionId, exitCode: 1 }));
      console.error(`[terminal] Failed to spawn PTY for session ${sessionId}:`, err);
      return;
    }

    console.log(`[terminal] PTY spawned for session ${sessionId}, pid=${ptyProcess.pid}`);

    // Kill any existing PTY for this id before overwriting — the old onExit identity
    // guard will see a mismatch and skip its cleanup, so we do it here.
    const existing = this.sessions.get(sessionId);
    if (existing) {
      console.log(
        `[terminal] Replacing existing PTY for session ${sessionId}, killing old pid=${existing.ptyProcess.pid}`,
      );
      this.disposeSession(sessionId, existing);
      try {
        existing.ptyProcess.kill('SIGKILL');
      } catch {
        // already dead
      }
    }

    // Headless mirror of the PTY screen. Reconnecting browsers get a serialized
    // snapshot of this terminal's state — replaying raw output chunks would tear
    // TUI repaints, whose cursor-relative frames only render correctly against
    // the screen they were emitted into. convertEol mirrors the browser xterm.
    const screen = new HeadlessTerminal({
      cols,
      rows,
      scrollback: SCROLLBACK_LINES,
      convertEol: true,
      allowProposedApi: true,
    });
    const serializeAddon = new SerializeAddon();
    // The serialize addon is typed against the DOM build's Terminal but runs on
    // the same core as headless — upstream types just don't cover the pairing.
    screen.loadAddon(serializeAddon as unknown as ITerminalAddon);

    const session: PersistentSession = {
      ptyProcess,
      sessionId,
      workingDir,
      command,
      state: 'active',
      screen,
      serializeAddon,
      isSgrMouseOn: trackSgrMouse(screen),
      lastActivity: Date.now(),
    };
    this.sessions.set(sessionId, session);
    screen.parser.registerOscHandler(AGENT_EXIT_OSC, (payload) => {
      if (payload === AGENT_EXIT_PAYLOAD && !session.agentExited) {
        session.agentExited = true;
        this.sendToServer?.(JSON.stringify({ t: 'agentExit', sessionId }));
      }
      return true;
    });
    void this.branchWatcher
      ?.watch(sessionId, workingDir)
      .catch((err) =>
        console.warn(`[terminal] branch watch failed for session ${sessionId}:`, err),
      );

    // Activity detection (badges): runs regardless of whether a browser is
    // attached, so per-project status is available for unmounted terminals.
    const activityParser = createTerminalActivityParser();
    const activityTracker = createActivityTracker({
      debounceMs: ACTIVITY_DEBOUNCE_MS,
      suppressMs: ACTIVITY_SUPPRESS_MS,
      onActivity: (event) => {
        const state: TerminalActivityState = event === 'start' ? 'active' : event;
        this.sendToServer?.(JSON.stringify({ t: 'act', sessionId, state }));
      },
    });
    this.activity.set(sessionId, { parser: activityParser, tracker: activityTracker });

    ptyProcess.onData((data) => {
      session.lastActivity = Date.now();
      session.screen.write(data);

      // Feed activity detection before the attach check — badges must reflect
      // output even while the session is suspended (no browser attached).
      const { hasBell, hasPrompt } = activityParser.parse(data);
      if (hasBell) activityTracker.handleBell();
      else if (data.length > 0) activityTracker.bumpActivity(hasPrompt);

      if (session.state === 'active') {
        this.sendToServer?.(JSON.stringify({ t: 'o', sessionId, d: data }));
      }
    });

    ptyProcess.onExit(({ exitCode, signal }) => {
      const code = exitCode ?? 0;
      console.log(
        `[terminal] Session ${sessionId} exited: code=${code} signal=${signal ?? 'null'} state=${session.state} pid=${ptyProcess.pid}`,
      );
      // Only act if this PTY is still the registered instance — a respawn may have replaced it.
      if (this.sessions.get(sessionId) !== session) {
        console.log(`[terminal] Session ${sessionId} exit ignored — PTY was replaced`);
        return;
      }
      this.sendToServer?.(JSON.stringify({ t: 'exit', sessionId, exitCode: code }));
      this.sessions.delete(sessionId);
      this.disposeSession(sessionId, session);
      console.log(
        `[terminal] Remaining sessions: [${this.sessions
          .all()
          .map((s) => s.sessionId)
          .join(', ')}]`,
      );
    });
  }

  // `agentOnly` input is text that must never reach the shell left after the agent.
  write(sessionId: string, data: string, agentOnly?: boolean): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      console.warn(`[terminal] write: session ${sessionId} not found, ignoring`);
      return;
    }
    if (agentOnly && session.agentExited) {
      console.warn(`[terminal] write: agent of session ${sessionId} has ended, dropping input`);
      return;
    }
    try {
      session.ptyProcess.write(data);
      this.activity.get(sessionId)?.tracker.resetOnUserInput();
    } catch (err) {
      console.warn(`[terminal] write failed for session ${sessionId}:`, err);
    }
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      console.warn(`[terminal] resize: session ${sessionId} not found, ignoring`);
      return;
    }
    // Browsers re-assert their size whenever their pane becomes the one being
    // looked at, because another device may have resized the PTY meanwhile.
    // Most of those land on a size the PTY already has, and passing one on
    // would cost the program a SIGWINCH redraw for nothing.
    if (session.screen.cols === cols && session.screen.rows === rows) return;
    try {
      session.ptyProcess.resize(cols, rows);
      session.screen.resize(cols, rows);
      // The PTY redraws on resize; don't count that burst as activity.
      this.activity.get(sessionId)?.tracker.suppressOutput(RESIZE_SUPPRESS_MS);
    } catch (err) {
      console.warn(`[terminal] resize failed for session ${sessionId}:`, err);
    }
  }

  kill(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      console.warn(`[terminal] kill: session ${sessionId} not found`);
      return;
    }

    console.log(`[terminal] Killing session ${sessionId}, pid=${session.ptyProcess.pid}`);

    try {
      session.ptyProcess.kill('SIGTERM');
    } catch {
      // already dead
    }

    const killTimer = setTimeout(() => {
      console.log(`[terminal] SIGTERM timeout for session ${sessionId}, sending SIGKILL`);
      try {
        session.ptyProcess.kill('SIGKILL');
      } catch {
        // already dead
      }
    }, SIGTERM_TIMEOUT_MS);

    // Clear timer if process exits on its own
    session.ptyProcess.onExit(() => clearTimeout(killTimer));
    this.sessions.delete(sessionId);
    this.disposeSession(sessionId, session);
  }

  handleReconnect(sessionId: string, cols?: number, rows?: number): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      console.warn(
        `[terminal] handleReconnect: session ${sessionId} NOT FOUND — sending exit -1. Known sessions: [${this.sessions
          .all()
          .map((s) => `${s.sessionId}(${s.state})`)
          .join(', ')}]`,
      );
      this.sendToServer?.(JSON.stringify({ t: 'exit', sessionId, exitCode: -1 }));
      return;
    }

    console.log(`[terminal] handleReconnect: session ${sessionId} found, state=${session.state}`);
    session.state = 'active';
    session.suspendedAt = undefined;

    // Serialize at the size the reattaching browser renders at. The mirror keeps
    // whatever size it last held, which is the spawn default for a session no
    // browser ever fitted; a snapshot addressed to that geometry lands in the
    // pane as torn frames and blank rows. The size given here is the last one a
    // browser reported, so a pane that has since changed size still corrects it
    // with its own resize after attaching.
    if (cols && rows) this.resize(sessionId, cols, rows);

    // A reconnect is a known-noisy event, not the program doing something:
    // sockets drop often, and each reattach can resize the PTY and make it
    // repaint. That burst outlives the resize path's own 1s window, so it is
    // widened here — after resize, whose shorter window would otherwise replace
    // this one. Without it every reattached terminal settles to `done` and
    // reads as finished work.
    this.activity.get(sessionId)?.tracker.suppressOutput(ACTIVITY_SUPPRESS_MS);

    // Serialize only after xterm's write queue has drained, so output that
    // arrived just before the reconnect is part of the snapshot.
    session.screen.write('', () => {
      // The flush is async — the session may have been killed, expired, or
      // replaced meanwhile, and its screen disposed. Same identity guard as
      // the onExit handler; serializing a disposed terminal would throw, and
      // an uncaught throw here takes down every session via shutdown().
      if (this.sessions.get(sessionId) !== session) {
        console.log(
          `[terminal] handleReconnect: session ${sessionId} gone before flush, skipping snapshot`,
        );
        return;
      }
      const screenState = session.serializeAddon.serialize({
        scrollback: SNAPSHOT_SCROLLBACK_LINES,
      });
      const snapshot = session.isSgrMouseOn() ? screenState + SGR_MOUSE_ON : screenState;
      console.log(
        `[terminal] handleReconnect: session ${sessionId} snapshot ${snapshot.length} chars`,
      );
      this.sendToServer?.(
        JSON.stringify({
          t: 'reconnected',
          sessionId,
          snapshot,
          cols: session.screen.cols,
          rows: session.screen.rows,
        } satisfies TerminalReconnectedEvent),
      );
    });
  }

  suspend(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      console.warn(`[terminal] suspend: session ${sessionId} not found`);
      return;
    }
    console.log(
      `[terminal] Session ${sessionId} suspended (WS disconnected), state was=${session.state}, pid=${session.ptyProcess.pid}`,
    );
    session.state = 'suspended';
    session.suspendedAt = Date.now();
  }

  // The user viewed/focused the terminal in a browser — clear its activity
  // state so daemon-computed badges stop reporting done/waiting.
  acknowledge(sessionId: string): void {
    this.activity.get(sessionId)?.tracker.acknowledge();
  }

  // Current activity state per live session, sent with the reconnect sync so
  // the server heals states dropped while the relay was down.
  getActivityStates(): { sessionId: string; state: TerminalActivityState }[] {
    return Array.from(this.activity.entries(), ([sessionId, a]) => ({
      sessionId,
      state: a.tracker.getState(),
    }));
  }

  getExitedAgentSessions(): string[] {
    return this.sessions
      .all()
      .filter((session) => session.agentExited)
      .map((session) => session.sessionId);
  }

  getAllSessions(): PersistentSession[] {
    return this.sessions.all();
  }

  killAll(): void {
    for (const session of this.sessions.all()) {
      this.kill(session.sessionId);
    }
  }
}
