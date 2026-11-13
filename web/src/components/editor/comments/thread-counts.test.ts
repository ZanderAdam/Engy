import { describe, it, expect } from 'vitest';
import { countThreads } from './thread-counts';

describe('countThreads', () => {
  it('[FR-EDITOR-310] should count open and resolved threads separately', () => {
    const counts = countThreads([{ resolved: false }, { resolved: true }, { resolved: true }]);

    expect(counts).toEqual({ open: 1, resolved: 2 });
  });

  it('should ignore deleted threads', () => {
    const counts = countThreads([{ resolved: false, deletedAt: new Date() }, { resolved: true }]);

    expect(counts).toEqual({ open: 0, resolved: 1 });
  });

  it('should return zero counts for no threads', () => {
    expect(countThreads([])).toEqual({ open: 0, resolved: 0 });
  });
});
