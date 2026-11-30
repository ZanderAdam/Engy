import { describe, expect, it, vi } from 'vitest';
import { createPendingOpen } from './pending-open';

describe('createPendingOpen', () => {
  describe('request', () => {
    it('[FR-TERMINAL-2090] should hold an open until the dock has restored its sessions', () => {
      const open = vi.fn();
      const pending = createPendingOpen<string>(open);
      const dock = {};

      pending.request('a', dock);
      expect(open).not.toHaveBeenCalled();

      pending.restored(dock);
      expect(open).toHaveBeenCalledExactlyOnceWith('a');
    });

    it('[FR-TERMINAL-2090] should open at once on a restored dock', () => {
      const open = vi.fn();
      const pending = createPendingOpen<string>(open);
      const dock = {};
      pending.restored(dock);

      pending.request('a', dock);

      expect(open).toHaveBeenCalledExactlyOnceWith('a');
    });

    it('[FR-TERMINAL-2090] should hold an open for a new dock that replaced a restored one', () => {
      const open = vi.fn();
      const pending = createPendingOpen<string>(open);
      pending.restored({});
      const remounted = {};

      pending.request('a', remounted);
      expect(open).not.toHaveBeenCalled();

      pending.restored(remounted);
      expect(open).toHaveBeenCalledExactlyOnceWith('a');
    });

    it('[FR-TERMINAL-2090] should hold an open while no dock exists', () => {
      const open = vi.fn();
      const pending = createPendingOpen<string>(open);

      pending.request('a', null);
      pending.request('b', null);
      pending.restored({});

      expect(open.mock.calls).toEqual([['a'], ['b']]);
    });
  });
});
