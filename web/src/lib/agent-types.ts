import { buildAddDirFlags, shellEscape } from './shell';

export type AgentTypeId = 'claude' | 'codex';

/**
 * Per-agent workspace overrides, stored as a JSON column on the workspaces
 * table (`agent_settings`). Keyed by agent type id as plain strings so adding
 * an agent needs only a registry entry, never a schema migration.
 */
export interface AgentSettings {
  /** false hides the agent from terminal pickers and refuses terminal_spawn. */
  active?: boolean;
  /** Mode id from the agent's registry `modes` list; unknown ids fall back to the default. */
  mode?: string;
  planSkill?: string | null;
  implementSkill?: string | null;
  /**
   * Turns on PreCompact memory capture in the Engy session mod (off by
   * default). Each firing is a real, billed model call, so this rides the
   * same per-agent settings blob every other agent toggle already reaches
   * every spawn call site through, rather than a new top-level workspace
   * column that would need threading into each one individually.
   */
  memoryCapture?: boolean;
}

export type WorkspaceAgentSettings = Partial<Record<string, AgentSettings>>;

interface AgentMode {
  id: string;
  label: string;
  description: string;
}

interface BuildAgentCommandOptions {
  prompt?: string;
  systemPrompt?: string;
  additionalDirs?: string[];
  dangerouslySkipPermissions?: boolean;
  userSettingsOnly?: boolean;
  /** Engy MCP endpoint injected into the spawned CLI so it can call Engy tools. */
  mcpUrl?: string;
  /** Workspace per-agent overrides — the command picks up its own agent's mode. */
  agentSettings?: WorkspaceAgentSettings | null;
  /**
   * Resume a previous agent-CLI conversation. Non-empty = resume that session id;
   * empty string = open the CLI's interactive resume picker. When set,
   * prompt/systemPrompt are ignored (the resumed conversation already has its context).
   */
  resumeSessionId?: string;
}

interface AgentType {
  id: AgentTypeId;
  label: string;
  modes: AgentMode[];
  defaultModeId: string;
  buildCommand(options?: BuildAgentCommandOptions): string;
  /**
   * PTY paste mechanics for dispatch delivery. TUIs differ in how a bracketed
   * paste must be submitted: `submitDelayMs` is the wait between the paste and
   * the Enter key (an Enter sent too soon is swallowed by Ink-style renderers),
   * `enterCount` is how many Enter presses trigger submission after a paste.
   */
  paste: { enterCount: number; submitDelayMs: number };
}

const MCP_SERVER_NAME = 'Engy';

/** Set on every terminal by the daemon, which holds the token (`client/src/terminal/manager.ts`). */
const MCP_TOKEN_ENV = 'ENGY_MCP_TOKEN';

// The command is built before the terminal's sessionId exists, so getMcpUrl
// emits a placeholder in the per-session MCP path; the terminal server swaps in
// the real sessionId at spawn time. That id becomes the agent's identity — every
// tool call it makes arrives at /mcp/<sessionId>, so the server knows who's
// calling (and thus its agent type). See web/src/server/ws/terminal-server.ts.
export const MCP_SESSION_PLACEHOLDER = '__ENGY_SESSION__';

/**
 * Env prefix that points the Engy plugin at this session: its `.mcp.json` reads
 * `ENGY_MCP_URL` (and `ENGY_MCP_TOKEN` from the terminal env), and its session mod
 * (`plugins/engy/hooks/engy-session.ts`) reads `ENGY_HOOK_URL`. The plugin is
 * enabled user-wide, so without them it falls back to the plain `/mcp` endpoint
 * and the mod stays inert.
 */
function claudeEnvPrefix(options?: BuildAgentCommandOptions): string {
  if (!options?.mcpUrl) return '';
  const hookUrl = options.mcpUrl.replace('/mcp/', '/hooks/');
  let prefix = `ENGY_MCP_URL='${shellEscape(options.mcpUrl)}' ENGY_HOOK_URL='${shellEscape(hookUrl)}' `;
  if (options.agentSettings?.claude?.memoryCapture) prefix += 'ENGY_MEMORY_CAPTURE=1 ';
  return prefix;
}

const CLAUDE_DEFAULT_MODE_ID = 'acceptEdits';

// The CLI also accepts `dontAsk` (deny everything not explicitly allowlisted,
// no prompting) — deliberately not offered: it is a CI/allowlist mode that
// would make an interactive Engy terminal silently refuse every action.
const CLAUDE_MODES: AgentMode[] = [
  { id: 'default', label: 'Default', description: 'Prompt on first use of each tool' },
  {
    id: 'acceptEdits',
    label: 'Accept edits',
    description: 'Auto-accept edits in the working directory',
  },
  { id: 'plan', label: 'Plan', description: 'Read-only analysis and planning' },
  {
    id: 'auto',
    label: 'Auto',
    description: 'Claude decides; a safety classifier blocks destructive actions',
  },
  {
    id: 'bypassPermissions',
    label: 'Bypass permissions',
    description: 'Approve everything without prompting',
  },
];

function coerceModeId(modes: AgentMode[], defaultModeId: string, mode: string | undefined): string {
  return mode && modes.some((m) => m.id === mode) ? mode : defaultModeId;
}

/** Permission flags shared by claude's fresh-spawn and resume commands. */
function claudePermissionFlags(options?: BuildAgentCommandOptions): string {
  const sources = options?.userSettingsOnly ? ' --setting-sources user' : '';
  if (options?.dangerouslySkipPermissions) return ` --dangerously-skip-permissions${sources}`;
  const mode = coerceModeId(
    CLAUDE_MODES,
    CLAUDE_DEFAULT_MODE_ID,
    options?.agentSettings?.claude?.mode,
  );
  return ` --permission-mode ${mode}${sources}`;
}

const claude: AgentType = {
  id: 'claude',
  label: 'Claude',
  modes: CLAUDE_MODES,
  defaultModeId: CLAUDE_DEFAULT_MODE_ID,
  paste: { enterCount: 1, submitDelayMs: 350 },
  buildCommand(options) {
    const resumeSessionId = options?.resumeSessionId;

    if (resumeSessionId !== undefined) {
      // Resumed conversations carry their own context — prompt and system
      // prompt are dropped, but runtime grants (dirs, MCP, permissions) are not
      // part of the conversation and must be re-issued.
      let cmd = `${claudeEnvPrefix(options)}claude --resume`;
      if (resumeSessionId !== '') {
        cmd += ` '${shellEscape(resumeSessionId)}'`;
      }
      cmd += buildAddDirFlags(options?.additionalDirs ?? []);
      cmd += claudePermissionFlags(options);
      return cmd;
    }

    let cmd = `${claudeEnvPrefix(options)}claude`;
    if (options?.prompt) {
      cmd += ` '${shellEscape(options.prompt)}'`;
    }
    cmd += buildAddDirFlags(options?.additionalDirs ?? []);
    if (options?.systemPrompt) {
      cmd += ` --append-system-prompt '${shellEscape(options.systemPrompt)}'`;
    }
    cmd += claudePermissionFlags(options);
    cmd += ` --session-id ${MCP_SESSION_PLACEHOLDER}`;
    return cmd;
  },
};

// Codex splits autonomy across two flags (--sandbox and --ask-for-approval);
// the dropdown exposes single presets so it mirrors Claude's one-mode UX.
const CODEX_MODES: AgentMode[] = [
  { id: 'read-only', label: 'Read only', description: 'Analyse without writing' },
  {
    id: 'workspace-write',
    label: 'Workspace write',
    description: 'Edit the workspace, ask beyond it',
  },
  { id: 'full-auto', label: 'Full auto', description: 'Workspace write, never ask for approval' },
  { id: 'danger-full-access', label: 'Full access', description: 'No sandbox — dangerous' },
];

const CODEX_MODE_FLAGS: Record<string, string> = {
  'read-only': ' --sandbox read-only',
  'workspace-write': ' --sandbox workspace-write',
  'full-auto': ' --sandbox workspace-write --ask-for-approval never',
  'danger-full-access': ' --sandbox danger-full-access',
};

const codex: AgentType = {
  id: 'codex',
  label: 'Codex',
  modes: CODEX_MODES,
  // workspace-write is the equivalent of Claude's acceptEdits: edit the
  // workspace, still prompt for anything outside it.
  defaultModeId: 'workspace-write',
  paste: { enterCount: 1, submitDelayMs: 350 },
  buildCommand(options) {
    const resumeSessionId = options?.resumeSessionId;

    if (resumeSessionId !== undefined) {
      if (resumeSessionId !== '') {
        return `codex resume '${shellEscape(resumeSessionId)}'`;
      }
      return 'codex resume';
    }

    let cmd = 'codex';
    // Codex has no system-prompt flag — fold the context block into the
    // initial prompt when one exists. A context-only invocation would burn a
    // turn on the orientation text, so plain terminals skip it (codex picks up
    // repo context from AGENTS.md instead).
    const prompt =
      options?.prompt && options?.systemPrompt
        ? `${options.systemPrompt}\n\n${options.prompt}`
        : options?.prompt;
    if (prompt) {
      cmd += ` '${shellEscape(prompt)}'`;
    }
    const mode = coerceModeId(
      CODEX_MODES,
      this.defaultModeId,
      options?.agentSettings?.[this.id]?.mode,
    );
    // The read-only sandbox rejects --add-dir (additional WRITABLE roots), so
    // those flags are only valid when the sandbox can write at all.
    const readOnly = !options?.dangerouslySkipPermissions && mode === 'read-only';
    if (!readOnly) {
      cmd += buildAddDirFlags(options?.additionalDirs ?? []);
    }
    if (options?.mcpUrl) {
      // Ephemeral config override — registers the Engy MCP server for this
      // invocation only, without touching ~/.codex/config.toml. Each value is a
      // TOML string (inner double quotes), wrapped in a single-quoted shell arg,
      // so escape both layers.
      const tomlUrl = options.mcpUrl.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      cmd += ` -c 'mcp_servers.${MCP_SERVER_NAME}.url="${shellEscape(tomlUrl)}"'`;
      cmd += ` -c 'mcp_servers.${MCP_SERVER_NAME}.env_http_headers={"x-engy-token"="${MCP_TOKEN_ENV}"}'`;
    }
    if (options?.dangerouslySkipPermissions) {
      cmd += ' --dangerously-bypass-approvals-and-sandbox';
    } else {
      cmd += CODEX_MODE_FLAGS[mode];
    }
    return cmd;
  },
};

const AGENT_TYPES: Record<AgentTypeId, AgentType> = { claude, codex };

export function getAgentType(id: AgentTypeId | undefined): AgentType {
  return AGENT_TYPES[id ?? 'claude'];
}

export function listAgentTypes(): AgentType[] {
  return Object.values(AGENT_TYPES);
}

export function isAgentTypeId(value: string): value is AgentTypeId {
  return value in AGENT_TYPES;
}

/** Coerce a stored/user value to a valid agent id, defaulting to claude. */
export function coerceAgentTypeId(value: string | null | undefined): AgentTypeId {
  return value != null && isAgentTypeId(value) ? value : 'claude';
}

/** Agents default to active; only an explicit `active: false` deactivates. */
export function isAgentActive(
  settings: WorkspaceAgentSettings | null | undefined,
  agentType: AgentTypeId,
): boolean {
  return settings?.[agentType]?.active !== false;
}

export function isAgentModeId(agentType: AgentTypeId, mode: string): boolean {
  return getAgentType(agentType).modes.some((m) => m.id === mode);
}

/** The workspace-configured mode for an agent, falling back to the agent's default. */
export function resolveAgentMode(
  settings: WorkspaceAgentSettings | null | undefined,
  agentType: AgentTypeId,
): string {
  const agent = getAgentType(agentType);
  return coerceModeId(agent.modes, agent.defaultModeId, settings?.[agentType]?.mode);
}

const UNATTENDED_MODE_IDS: Record<AgentTypeId, string[]> = {
  claude: ['auto', 'bypassPermissions'],
  codex: ['full-auto', 'danger-full-access'],
};

/**
 * Settings for a terminal that an agent or an automatic job starts (not the user
 * from the UI): modes that skip approval fall back to the agent's default mode.
 */
export function withApprovalRequiredModes(
  settings: WorkspaceAgentSettings | null | undefined,
): WorkspaceAgentSettings {
  const safe: WorkspaceAgentSettings = { ...settings };
  for (const agent of listAgentTypes()) {
    const entry = safe[agent.id];
    if (entry?.mode && UNATTENDED_MODE_IDS[agent.id].includes(entry.mode)) {
      safe[agent.id] = { ...entry, mode: agent.defaultModeId };
    }
  }
  return safe;
}

export const DEFAULT_PLAN_SKILL = '/engy:plan';
export const DEFAULT_IMPLEMENT_SKILL = '/engy:implement';

/**
 * Plan/implement skills for an agent: per-agent override first, then the
 * legacy workspace-level columns (pre-dating per-agent settings), then the
 * engy defaults.
 */
export function resolveAgentSkills(
  workspace: {
    planSkill?: string | null;
    implementSkill?: string | null;
    agentSettings?: WorkspaceAgentSettings | null;
  },
  agentType: AgentTypeId,
): { planSkill: string; implementSkill: string } {
  const entry = workspace.agentSettings?.[agentType];
  return {
    planSkill: entry?.planSkill || workspace.planSkill || DEFAULT_PLAN_SKILL,
    implementSkill: entry?.implementSkill || workspace.implementSkill || DEFAULT_IMPLEMENT_SKILL,
  };
}

export function buildAgentCommand(
  agentType: AgentTypeId | undefined,
  options?: BuildAgentCommandOptions,
): string {
  return getAgentType(agentType).buildCommand(options);
}

/** Engy MCP endpoint of the server the browser is talking to (dev ports included). */
export function getMcpUrl(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  // Auth comes from ENGY_MCP_TOKEN in the terminal env, never the URL.
  return `${window.location.origin}/mcp/${MCP_SESSION_PLACEHOLDER}`;
}

const CLAUDE_PROMPT_ARG = /^((?:[A-Z_][A-Z0-9_]*='(?:[^']|'\\'')*' )*)claude '(?:[^']|'\\'')*'/;
const SESSION_ID_FLAG = /--session-id ('(?:[^'\\]|\\.)*'|\S+)/;

/**
 * Rerunning `claude --session-id X` fails on a duplicate session id, and the
 * original prompt would land as a new turn in the resumed conversation.
 */
export function toClaudeResumeCommand(command: string): string {
  const withoutPrompt = command.replace(CLAUDE_PROMPT_ARG, '$1claude');
  const resumed = withoutPrompt.replace(SESSION_ID_FLAG, '--resume $1');
  if (resumed === withoutPrompt) return command;
  return resumed;
}
