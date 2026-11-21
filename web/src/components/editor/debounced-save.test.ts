import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDebouncedSave } from './debounced-save';

describe('createDebouncedSave', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('schedule', () => {
    it('should save once after the delay when called repeatedly', () => {
      const save = vi.fn();
      const autosave = createDebouncedSave(save, 1500);

      autosave.schedule();
      vi.advanceTimersByTime(1000);
      autosave.schedule();
      vi.advanceTimersByTime(1499);
      expect(save).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(save).toHaveBeenCalledTimes(1);
      expect(autosave.pending).toBe(false);
    });
  });

  describe('flushPending', () => {
    it('should save at once when a save is pending', () => {
      const save = vi.fn();
      const autosave = createDebouncedSave(save, 1500);

      autosave.schedule();
      autosave.flushPending();

      expect(save).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1500);
      expect(save).toHaveBeenCalledTimes(1);
    });

    it('should not save when nothing is pending', () => {
      const save = vi.fn();
      const autosave = createDebouncedSave(save, 1500);

      autosave.flushPending();

      expect(save).not.toHaveBeenCalled();
    });
  });

  describe('cancel', () => {
    it('should drop the pending save', () => {
      const save = vi.fn();
      const autosave = createDebouncedSave(save, 1500);

      autosave.schedule();
      autosave.cancel();
      vi.advanceTimersByTime(1500);

      expect(save).not.toHaveBeenCalled();
      expect(autosave.pending).toBe(false);
    });
  });
});
