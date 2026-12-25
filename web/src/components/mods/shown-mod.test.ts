import { describe, it, expect } from 'vitest';
import { shownMod } from './shown-mod';
import type { ModInfo } from './types';

const known = { id: 'a', dir: '/repo/.engy/mods/a' } as ModInfo;

describe('mod that stays open', () => {
  it('[FR-MODS-130] should stay while its folder cannot be read', () => {
    const errors = [
      { sourcePath: '/repo/.engy/mods', message: 'cannot read: No daemon connected' },
    ];

    expect(shownMod(undefined, known, errors)).toBe(known);
  });

  it('[FR-MODS-130] should close when a successful list does not have it', () => {
    const errors = [{ sourcePath: '/other/.engy/mods', message: 'cannot read: No daemon' }];

    expect(shownMod(undefined, known, errors)).toBeUndefined();
    expect(shownMod(undefined, known, [])).toBeUndefined();
  });
});
