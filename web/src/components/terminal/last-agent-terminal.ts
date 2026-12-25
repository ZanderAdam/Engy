const STORAGE_KEY = 'engy:last-agent-terminals';
const KEPT_PER_PROJECT = 10;

interface TerminalProject {
  workspaceSlug?: string;
  projectSlug?: string;
}

function load(): Record<string, string[]> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, string[]>;
  } catch {
    return {};
  }
}

export function recentAgentTerminals({ workspaceSlug, projectSlug }: TerminalProject): string[] {
  return load()[`${workspaceSlug}/${projectSlug}`] ?? [];
}

export function rememberAgentTerminal(
  sessionId: string,
  { workspaceSlug, projectSlug }: TerminalProject,
): void {
  if (!projectSlug) return;
  const all = load();
  const key = `${workspaceSlug}/${projectSlug}`;
  const others = (all[key] ?? []).filter((id) => id !== sessionId);
  all[key] = [sessionId, ...others].slice(0, KEPT_PER_PROJECT);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // localStorage may be full or unavailable
  }
}
