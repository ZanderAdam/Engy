import { toBracketedPaste } from '@/components/terminal/bracketed-paste';
import { shellGroupKey } from '@/components/terminal/group-key';
import type { ResolvedTarget } from '@/components/terminal/use-send-to-terminal';

const REACH_TIMEOUT_MS = 10_000;
const REACH_POLL_MS = 100;

export interface ModTarget {
  sessionId: string;
  title: string;
}

export type TargetResolution =
  /** `hiddenIn` is the group of a dock that must be shown before a send. */
  { target: ModTarget; hiddenIn?: string } | { target: null; reason: string };

interface AgentTerminal {
  sessionId: string;
  description: string;
  groupKey?: string;
  agentExited?: boolean;
}

interface ResolveInput {
  /** The selected terminal of a visible dock in the in-app tab that shows the mod. */
  active: ResolvedTarget | null;
  recent: string[];
  agents: readonly AgentTerminal[];
  /** The group of the right dock of this tab. */
  groupKey: string;
}

export function resolveModTarget({
  active,
  recent,
  agents,
  groupKey,
}: ResolveInput): TargetResolution {
  const ended = new Set(agents.filter((a) => a.agentExited).map((a) => a.sessionId));
  if (active) {
    if (ended.has(active.sessionId)) {
      return {
        target: null,
        reason: 'The agent in this terminal has ended. Open an agent terminal and send again.',
      };
    }
    if (!active.agent) {
      return {
        target: null,
        reason: 'The active terminal is a plain shell. Open an agent terminal and try again.',
      };
    }
    return { target: { sessionId: active.sessionId, title: active.title } };
  }
  // The docks of this tab can only open the terminals of their own groups.
  const groups = [groupKey, shellGroupKey(groupKey)];
  for (const sessionId of recent) {
    const agent = agents.find((a) => a.sessionId === sessionId && !a.agentExited);
    if (agent?.groupKey && groups.includes(agent.groupKey)) {
      return { target: { sessionId, title: agent.description }, hiddenIn: agent.groupKey };
    }
  }
  return {
    target: null,
    reason:
      'No agent terminal for this project. Open an agent terminal, click in it, then try again.',
  };
}

interface InjectDetail {
  context: string;
  terminalId: string;
  resolveOnly?: true;
  handled?: boolean;
  ready?: boolean;
  written?: boolean;
}

// No tabId: the terminal can be mounted by the manager of any in-app tab.
function inject(detail: InjectDetail): InjectDetail {
  window.dispatchEvent(new CustomEvent('terminal:inject', { detail }));
  return detail;
}

export async function pasteIntoTerminal(
  sessionId: string,
  text: string,
  reveal: (sessionId: string) => void,
): Promise<void> {
  const paste = toBracketedPaste(text);
  // A terminal can report ready while its socket is closed, so only the write itself counts.
  const tryPaste = () =>
    inject({ context: '', terminalId: sessionId, resolveOnly: true }).ready === true &&
    inject({ context: paste, terminalId: sessionId }).written === true;
  if (tryPaste()) return;
  reveal(sessionId);
  const deadline = Date.now() + REACH_TIMEOUT_MS;
  do {
    if (Date.now() >= deadline) {
      throw new Error('The terminal did not connect. Open it in Engy and send again.');
    }
    await new Promise((resolve) => setTimeout(resolve, REACH_POLL_MS));
  } while (!tryPaste());
}

interface SendInput {
  text: string;
  submit: boolean;
  directSubmit: boolean;
  resolve: () => TargetResolution;
  reveal: (sessionId: string, groupKey: string) => void;
  submitText: (sessionId: string, text: string) => Promise<unknown>;
  pasteText: (sessionId: string, text: string) => Promise<unknown>;
}

export async function sendToTarget(input: SendInput): Promise<void> {
  const { text, submit, directSubmit } = input;
  if (submit && !directSubmit) {
    throw new Error(
      'This mod cannot submit. Set "directSubmit": true in its mod.json, or send without submit.',
    );
  }
  const resolution = input.resolve();
  if (!resolution.target) throw new Error(resolution.reason);
  if (resolution.hiddenIn) input.reveal(resolution.target.sessionId, resolution.hiddenIn);
  const send = submit ? input.submitText : input.pasteText;
  await send(resolution.target.sessionId, text);
}
