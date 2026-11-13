import { describe, expect, it } from 'vitest';
import { parseTaskView, resolveTaskView } from './use-task-view';

describe('task view', () => {
  describe('parseTaskView', () => {
    it('should accept a known view', () => {
      expect(parseTaskView('eisenhower')).toBe('eisenhower');
    });

    it('should reject an unknown value', () => {
      expect(parseTaskView('table')).toBeUndefined();
      expect(parseTaskView(null)).toBeUndefined();
    });
  });

  describe('resolveTaskView', () => {
    it('should prefer a valid URL view over the stored view', () => {
      expect(resolveTaskView('graph', 'eisenhower')).toBe('graph');
    });

    it('should fall back to the stored view when the URL has none', () => {
      expect(resolveTaskView(null, 'eisenhower')).toBe('eisenhower');
    });

    it('should fall back to the stored view when the URL value is invalid', () => {
      expect(resolveTaskView('bogus', 'eisenhower')).toBe('eisenhower');
    });
  });
});
