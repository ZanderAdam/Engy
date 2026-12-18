import { isAgentTypeId, type AgentTypeId } from '@/lib/agent-types';
import type {
  TerminalActivityState,
  TerminalRailGroup,
  TerminalScope,
  TerminalTab,
  TurnEndReason,
} from './types';

/** One entry of `GET /api/terminal/sessions` (see terminal-session-list.ts). */
export interface SessionListItem {
  sessionId: string;
  scopeType: TerminalScope['scopeType'];
  scopeLabel: string;
  workingDir: string;
  agentCwd?: string;
  command?: string;
  agentType?: string;
  groupKey?: string;
  workspaceSlug?: string;
  projectSlug?: string;
  taskId?: number;
  worktreeBranch?: string;
  renamedLabel?: string;
  railGroup?: TerminalRailGroup;
  lastTitle?: string;
  agentTitle?: string;
  sessionTitle?: string;
  lastTurnEnd?: TurnEndReason;
  needsAttention?: boolean;
  attentionMessage?: string;
  orchestrator?: boolean;
  activityState?: TerminalActivityState;
  activityStateAt?: number;
  lastFailure?: { type: string; message: string; at: number };
  status: 'active' | 'suspended';
  browserCount: number;
  dormant?: boolean;
  brief?: string;
  spawnedBy?: string;
}

/**
 * Rebuild a dock tab from a listed session. A dormant session (its PTY died
 * with the daemon while nobody was attached) becomes a tab that opens no
 * socket until the user restores it.
 */
export function sessionToTab(s: SessionListItem, fallbackGroupKey: string): TerminalTab {
  return {
    sessionId: s.sessionId,
    scope: {
      scopeType: s.scopeType,
      scopeLabel: s.scopeLabel,
      workingDir: s.workingDir,
      agentCwd: s.agentCwd,
      command: s.command,
      agentType: isAgentTypeId(s.agentType ?? '') ? (s.agentType as AgentTypeId) : undefined,
      groupKey: s.groupKey ?? fallbackGroupKey,
      workspaceSlug: s.workspaceSlug ?? '',
      projectSlug: s.projectSlug,
      taskId: s.taskId,
      worktreeBranch: s.worktreeBranch,
      renamedLabel: s.renamedLabel,
    },
    status: s.dormant ? 'dormant' : 'connecting',
    railGroup: s.railGroup,
    brief: s.brief,
    spawnedBy: s.spawnedBy,
    activityState: s.activityState ?? 'idle',
    // A tab rebuilt after a reload or restart gets no OSC title until the agent
    // retitles, so the subtitle starts from the stored one.
    oscTitle: s.agentTitle ?? s.lastTitle,
    sessionTitle: s.sessionTitle,
    lastTurnEnd: s.lastTurnEnd,
    needsAttention: s.needsAttention,
    orchestrator: s.orchestrator,
  };
}
