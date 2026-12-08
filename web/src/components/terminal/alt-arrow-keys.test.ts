import { describe, it, expect } from 'vitest';
import { altArrowSequence } from './alt-arrow-keys';

function key(init: Partial<KeyboardEvent> & { key: string }): KeyboardEvent {
  return {
    altKey: false,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false,
    ...init,
  } as KeyboardEvent;
}

describe('alt arrow keys', () => {
  describe('altArrowSequence', () => {
    it('[FR-TERMINAL-2240] should send the Ctrl+arrow codes for Alt+arrow off macOS', () => {
      expect(altArrowSequence(key({ key: 'ArrowLeft', altKey: true }), false)).toBe('\x1b[1;5D');
      expect(altArrowSequence(key({ key: 'ArrowRight', altKey: true }), false)).toBe('\x1b[1;5C');
      expect(altArrowSequence(key({ key: 'ArrowUp', altKey: true }), false)).toBe('\x1b[1;5A');
      expect(altArrowSequence(key({ key: 'ArrowDown', altKey: true }), false)).toBe('\x1b[1;5B');
    });

    it('[FR-TERMINAL-2240] should send ESC b and ESC f for Option+Left and Option+Right on macOS', () => {
      expect(altArrowSequence(key({ key: 'ArrowLeft', altKey: true }), true)).toBe('\x1bb');
      expect(altArrowSequence(key({ key: 'ArrowRight', altKey: true }), true)).toBe('\x1bf');
    });

    it('[FR-TERMINAL-2240] should leave Option+Up and Option+Down to xterm on macOS', () => {
      expect(altArrowSequence(key({ key: 'ArrowUp', altKey: true }), true)).toBeNull();
      expect(altArrowSequence(key({ key: 'ArrowDown', altKey: true }), true)).toBeNull();
    });

    it('[FR-TERMINAL-2240] should leave an arrow with another modifier to xterm', () => {
      const left = { key: 'ArrowLeft', altKey: true };
      expect(altArrowSequence(key({ ...left, ctrlKey: true }), false)).toBeNull();
      expect(altArrowSequence(key({ ...left, shiftKey: true }), false)).toBeNull();
      expect(altArrowSequence(key({ ...left, metaKey: true }), true)).toBeNull();
      expect(altArrowSequence(key({ key: 'ArrowLeft' }), false)).toBeNull();
    });

    it('[FR-TERMINAL-2240] should leave Alt with a key that is not an arrow to xterm', () => {
      expect(altArrowSequence(key({ key: 'b', altKey: true }), false)).toBeNull();
    });
  });
});
