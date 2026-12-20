import type { ElementType } from 'react';
import {
  buildAgentCommand,
  getAgentType,
  getMcpUrl,
  type AgentTypeId,
  type WorkspaceAgentSettings,
} from '@/lib/agent-types';

export type TerminalScopeType = 'project' | 'workspace' | 'dir' | 'worktree';

// 'dormant' = the user parked the session, or the daemon restarted while nobody
// was attached. The tab is a placeholder with no socket until the user restores it.
export type TerminalStatus = 'connecting' | 'active' | 'exited' | 'error' | 'dormant';

export type TerminalActivityState = 'idle' | 'active' | 'waiting' | 'done';

/** Why the agent's last turn ended, from the session mod's turn.complete. */
export type TurnEndReason = 'answer' | 'aborted' | 'refusal' | 'error';

export type ContainerMode = 'host' | 'container';

// Four-state activity model (after agent-deck / herdr): active = working,
// waiting = blocked on input (bell/prompt), done = finished but unseen,
// idle = acknowledged. `done` is a calm steady green vs `waiting`'s urgent
// bouncing amber, so "finished" no longer masquerades as "needs input".
export const TERMINAL_ACTIVITY_STYLES: Partial<
  Record<TerminalActivityState | TerminalStatus, string>
> = {
  active: 'animate-pulse text-blue-500',
  waiting: 'animate-bounce text-amber-400',
  done: 'text-emerald-400',
  connecting: 'animate-pulse text-muted-foreground',
};

/** No PTY behind the tab: exited for good, or dormant until the user restores it. */
export function isStoppedTerminal(status: TerminalStatus): boolean {
  return status === 'exited' || status === 'dormant';
}

export function getTerminalIconStyle(tab: TerminalTab): string | undefined {
  if (tab.status === 'connecting') return TERMINAL_ACTIVITY_STYLES.connecting;
  if (isStoppedTerminal(tab.status)) return undefined;
  if (tab.activityState && tab.activityState !== 'idle')
    return TERMINAL_ACTIVITY_STYLES[tab.activityState];
  return undefined;
}

// Filled-box variant for the rail dots, where colouring the whole box (not just
// the icon stroke) makes the activity state legible at small size.
export const TERMINAL_ACTIVITY_BOX_STYLES: Record<TerminalActivityState, string> = {
  idle: 'bg-muted text-muted-foreground',
  active: 'bg-blue-500 text-white animate-pulse',
  waiting: 'bg-amber-400 text-black animate-pulse',
  done: 'bg-emerald-500 text-white',
};

export const TERMINAL_ERROR_BOX_STYLE = 'bg-destructive/25 text-destructive';

export function getTerminalRailBoxStyle(tab: TerminalTab): string {
  if (tab.status === 'connecting') return 'bg-muted text-muted-foreground animate-pulse';
  if (tab.status === 'error') return TERMINAL_ERROR_BOX_STYLE;
  if (isStoppedTerminal(tab.status)) return 'bg-muted/40 text-muted-foreground';
  return TERMINAL_ACTIVITY_BOX_STYLES[tab.activityState ?? 'idle'];
}

export interface TerminalScope {
  scopeType: TerminalScopeType;
  scopeLabel: string;
  workingDir: string;
  command?: string;
  groupKey: string;
  workspaceSlug: string;
  containerMode?: ContainerMode;
  taskId?: number;
  // Extra tasks a session covers from spawn (bulk implement). Linked server-side
  // only, never stored in meta, so `taskId` stays the one task the tab opened for.
  linkTaskIds?: number[];
  // Which agent CLI this terminal runs (undefined = plain shell when command
  // is unset, claude otherwise). Recorded in session meta for the worker
  // picker and dispatch paste behavior.
  agentType?: AgentTypeId;
  // Ingredients the command was built from, kept so the command can be
  // rebuilt for a different agent type or container mode (see scopeForAgent /
  // toContainerScope) without string surgery on the command itself.
  // agentSettings carries the workspace's per-agent overrides so a rebuild
  // for a DIFFERENT agent picks up that agent's configured mode.
  agentContext?: {
    systemPrompt?: string;
    additionalDirs?: string[];
    agentSettings?: WorkspaceAgentSettings | null;
  };
  // Project identity for per-project activity rollup (badges). Only set for
  // project/worktree scopes; workspace/dir scopes don't roll up to a project.
  projectId?: number;
  projectSlug?: string;
  // Worktree branch this terminal targets (undefined = default branch). Used to
  // group terminals by worktree in combined mode; does not affect groupKey.
  worktreeBranch?: string;
  // Where the agent reports it is, once it has moved — entering a worktree, or
  // a plain `cd`. Kept beside `workingDir` rather than replacing it: that one
  // is the spawn identity a respawn must land on, while surfaces that follow
  // the agent (the branch subheader, the diff link) read this one first.
  agentCwd?: string;
  // Manual rename, kept separate from scopeLabel so the original scope survives
  // to the tooltip and a later agent title can still take the main line.
  renamedLabel?: string;
  // Agent-CLI session id this terminal resumes (`claude --resume <id>`). Sent
  // to the server so history keeps tracking the original conversation instead
  // of forking a new row per resume.
  resumedFrom?: string;
  runOnce?: boolean;
}

export interface TerminalRailGroup {
  id: string;
  name: string;
}

export interface TerminalTab {
  sessionId: string;
  scope: TerminalScope;
  status: TerminalStatus;
  /** User-made rail group; stored on the server so it is the same on every device. */
  railGroup?: TerminalRailGroup;
  /** Summary of the work, kept when the session was parked. */
  brief?: string;
  /** The user asked to resume this dormant session; its next connect restores it. */
  restore?: boolean;
  /** Terminal id of the agent that opened this session. */
  spawnedBy?: string;
  activityState?: TerminalActivityState;
  // Subtitle under scopeLabel — from OSC 0/2 escapes when a browser is
  // attached, or seeded from the server's stored title otherwise.
  oscTitle?: string;
  // Claude's own name for the conversation; outranks oscTitle as the label.
  sessionTitle?: string;
  lastTurnEnd?: TurnEndReason;
  // Server-tracked: a Notification hook (permission prompt, agent needing
  // input, elicitation dialog) fired and hasn't been followed by a Stop,
  // UserPromptSubmit, or focus ack yet. Distinct from activityState so a
  // dismissed prompt doesn't masquerade as still-running activity.
  needsAttention?: boolean;
  orchestrator?: boolean;
}

export interface TerminalPanelParams {
  tab: TerminalTab;
}

export interface SplitPosition {
  referencePanel: string;
  direction: 'right' | 'below';
}

export interface TerminalDropdownEntry {
  id: string;
  label: string;
  tooltip?: string;
  // A leaf entry carries a `scope` (clicking opens that terminal). A branch
  // entry carries `children` and renders as a submenu (e.g. a repo with its
  // worktrees). Exactly one of the two is set.
  scope?: TerminalScope;
  children?: TerminalDropdownEntry[];
  icon?: ElementType;
}

export interface TerminalDropdownGroup {
  label?: string;
  entries: TerminalDropdownEntry[];
}

export function toContainerScope(scope: TerminalScope): TerminalScope {
  const command = scope.agentContext
    ? buildAgentCommand(scope.agentType, {
        ...scope.agentContext,
        dangerouslySkipPermissions: true,
        mcpUrl: getMcpUrl(),
      })
    : scope.command
        ?.replace(/--permission-mode \S+/, '--dangerously-skip-permissions')
        ?.replace(
          /--sandbox \S+( --ask-for-approval \S+)?/,
          '--dangerously-bypass-approvals-and-sandbox',
        );
  return {
    ...scope,
    containerMode: 'container',
    command,
  };
}

// Rebuild a scope's command for a different agent CLI from the recorded
// ingredients. Sessions share the original groupKey (they belong to the same
// project group); the label is prefixed so tabs are distinguishable.
export function scopeForAgent(scope: TerminalScope, agentType: AgentTypeId): TerminalScope {
  if (agentType === (scope.agentType ?? 'claude')) return scope;
  return {
    ...scope,
    agentType,
    scopeLabel: `${getAgentType(agentType).label.toLowerCase()}: ${scope.scopeLabel}`,
    // agentContext is set on every scope built by deriveScope / layout.tsx; an
    // externally constructed scope without it rebuilds a bare command (no
    // system prompt, dirs, or per-agent mode).
    command: buildAgentCommand(agentType, {
      ...(scope.agentContext ?? {}),
      dangerouslySkipPermissions: scope.containerMode === 'container',
      mcpUrl: getMcpUrl(),
    }),
  };
}
