import { describe, it, expect } from 'vitest';
import { questionListEntries, unansweredCountForSession } from './question-groups';

describe('question groups', () => {
  describe('questionListEntries', () => {
    it('[FR-QUESTION-140] should list task groups merged by task and session-only groups by session', () => {
      const entries = questionListEntries([
        { taskId: 7, sessionId: 'sess-a', count: 1 },
        { taskId: 7, sessionId: 'sess-b', count: 2 },
        { taskId: null, sessionId: 'term-1', count: 3 },
      ]);

      expect(entries).toEqual([
        { kind: 'task', taskId: 7, count: 3 },
        { kind: 'session', sessionId: 'term-1', count: 3 },
      ]);
    });

    it('[FR-TERMINAL-2370] should return no entries when nothing is unanswered', () => {
      expect(questionListEntries([])).toEqual([]);
    });
  });

  describe('unansweredCountForSession', () => {
    it('[FR-TERMINAL-2360] should count every unanswered question the session asked', () => {
      const rows = [
        { taskId: 7, sessionId: 'term-1', count: 1 },
        { taskId: null, sessionId: 'term-1', count: 2 },
        { taskId: null, sessionId: 'term-2', count: 5 },
      ];

      expect(unansweredCountForSession(rows, 'term-1')).toBe(3);
      expect(unansweredCountForSession(rows, 'term-3')).toBe(0);
    });
  });
});
