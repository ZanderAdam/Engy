export type TabCloseScope = 'others' | 'right' | 'all';

interface ClosablePanel {
  id: string;
  api: { close: () => void; setActive: () => void };
}

interface PanelGroup {
  panels: readonly ClosablePanel[];
  activePanel: ClosablePanel | undefined;
}

export function panelsToClose<T extends { id: string }>(
  panels: readonly T[],
  anchorId: string,
  scope: TabCloseScope,
): T[] {
  const index = panels.findIndex((p) => p.id === anchorId);
  if (index === -1) return [];
  switch (scope) {
    case 'all':
      return [...panels];
    case 'others':
      return panels.filter((p) => p.id !== anchorId);
    case 'right':
      return panels.slice(index + 1);
  }
}

export function activeLast<T extends { id: string }>(
  panels: readonly T[],
  activeId: string | undefined,
): T[] {
  const active = panels.filter((p) => p.id === activeId);
  return [...panels.filter((p) => p.id !== activeId), ...active];
}

export function closeGroupPanels(
  group: PanelGroup,
  anchorId: string,
  scope: TabCloseScope,
): void {
  const activeId = group.activePanel?.id;
  const closing = panelsToClose(group.panels, anchorId, scope);
  if (scope !== 'all' && closing.some((p) => p.id === activeId)) {
    group.panels.find((p) => p.id === anchorId)?.api.setActive();
  }
  for (const panel of activeLast(closing, activeId)) panel.api.close();
}
