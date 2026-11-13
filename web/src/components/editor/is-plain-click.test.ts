import { describe, it, expect } from 'vitest';
import { isPlainPrimaryClick } from './is-plain-click';

const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false };

describe('isPlainPrimaryClick', () => {
  it('should accept a plain left click', () => {
    expect(isPlainPrimaryClick(plain)).toBe(true);
  });

  it.each([
    ['meta', { metaKey: true }],
    ['ctrl', { ctrlKey: true }],
    ['shift', { shiftKey: true }],
    ['middle button', { button: 1 }],
    ['right button', { button: 2 }],
  ])('should reject a %s click', (_name, override) => {
    expect(isPlainPrimaryClick({ ...plain, ...override })).toBe(false);
  });
});
