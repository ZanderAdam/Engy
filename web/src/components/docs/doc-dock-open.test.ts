import { describe, it, expect, vi } from 'vitest';
import { activateOrAddPanel } from './doc-dock-open';

function fakeApi(openIds: string[]) {
  const setActive = vi.fn();
  return {
    setActive,
    getPanel: (id: string) => (openIds.includes(id) ? { api: { setActive } } : undefined),
  };
}

describe('activateOrAddPanel', () => {
  describe('when the file is already open', () => {
    it('[FR-EDITOR-270] should activate the existing panel without adding another', () => {
      const api = fakeApi(['docs/long.md', 'docs/rich.md']);
      const add = vi.fn();

      activateOrAddPanel(api, 'docs/rich.md', add);

      expect(api.setActive).toHaveBeenCalledOnce();
      expect(add).not.toHaveBeenCalled();
    });
  });

  describe('when the file is not open', () => {
    it('should add a panel for it', () => {
      const api = fakeApi(['docs/long.md']);
      const add = vi.fn();

      activateOrAddPanel(api, 'docs/rich.md', add);

      expect(add).toHaveBeenCalledWith(api, 'docs/rich.md');
      expect(api.setActive).not.toHaveBeenCalled();
    });
  });
});
