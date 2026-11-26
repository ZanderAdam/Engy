import { describe, it, expect } from 'vitest';
import { liveToggleSlot } from './live-toggle-slot';

describe('liveToggleSlot', () => {
  it('[FR-EDITOR-320] should put the toggle in the toolbar when the doc has no threads', () => {
    expect(liveToggleSlot({ commentable: true, hasThreads: false, panelCollapsed: false })).toBe(
      'toolbar',
    );
  });

  it('[FR-EDITOR-320] should put the toggle in the toolbar when the panel is collapsed', () => {
    expect(liveToggleSlot({ commentable: true, hasThreads: true, panelCollapsed: true })).toBe(
      'toolbar',
    );
  });

  it('[FR-EDITOR-320] should put the toggle only in the panel header when the panel is open', () => {
    expect(liveToggleSlot({ commentable: true, hasThreads: true, panelCollapsed: false })).toBe(
      'panel',
    );
  });

  it('should show no toggle on a doc that cannot be commented', () => {
    expect(
      liveToggleSlot({ commentable: false, hasThreads: false, panelCollapsed: true }),
    ).toBeNull();
  });
});
