import type { TerminalTab } from './types';

type LabelSource = Pick<TerminalTab, 'scope' | 'oscTitle' | 'sessionTitle'>;

/** The one-line label of the narrow dock tab: the live agent title stands in until a name exists. */
export function resolveTerminalLabel(tab: LabelSource): string {
  return tab.scope.renamedLabel ?? tab.sessionTitle ?? tab.oscTitle ?? tab.scope.scopeLabel;
}

/** The fixed name of a session, shown above its status in lists and on the board. */
export function resolveTerminalName(tab: LabelSource): string {
  return tab.scope.renamedLabel ?? tab.sessionTitle ?? tab.scope.scopeLabel;
}

/** What the session is doing now, when it is not already the name. */
export function resolveTerminalStatus(tab: LabelSource): string | undefined {
  return tab.oscTitle && tab.oscTitle !== resolveTerminalName(tab) ? tab.oscTitle : undefined;
}

export function resolveRenameSeed(tab: LabelSource): string {
  return resolveTerminalName(tab);
}
