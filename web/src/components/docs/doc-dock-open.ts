interface ActivatablePanel {
  api: { setActive: () => void };
}

interface PanelRegistry {
  getPanel: (id: string) => ActivatablePanel | undefined;
}

export function activateOrAddPanel<Api extends PanelRegistry>(
  api: Api,
  filePath: string,
  addPanel: (api: Api, filePath: string) => void,
): void {
  const existing = api.getPanel(filePath);
  if (existing) {
    existing.api.setActive();
    return;
  }
  addPanel(api, filePath);
}
