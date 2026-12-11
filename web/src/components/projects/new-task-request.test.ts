// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { NEW_TASK_EVENT, dispatchNewTaskRequest, newTaskProjectFor } from './new-task-request';

describe('new task request', () => {
  const received: Event[] = [];
  const listener = (event: Event) => received.push(event);

  afterEach(() => {
    window.removeEventListener(NEW_TASK_EVENT, listener);
    received.length = 0;
  });

  function dispatchAndCapture(projectId: number, tabId: string | null): Event {
    window.addEventListener(NEW_TASK_EVENT, listener);
    dispatchNewTaskRequest({ projectId, tabId });
    return received[0];
  }

  describe('newTaskProjectFor', () => {
    it('[FR-TERMINAL-2280] should open the dialog for the requested project in the asking tab', () => {
      const event = dispatchAndCapture(7, 'tab-a');
      expect(newTaskProjectFor(event, 'tab-a')).toBe(7);
    });

    it('[FR-TERMINAL-2280] should ignore a request from another tab', () => {
      const event = dispatchAndCapture(7, 'tab-a');
      expect(newTaskProjectFor(event, 'tab-b')).toBeNull();
    });

    it('should ignore a request made outside any tab', () => {
      const event = dispatchAndCapture(7, null);
      expect(newTaskProjectFor(event, 'tab-a')).toBeNull();
    });

    it('should ignore an event without a request', () => {
      expect(newTaskProjectFor(new CustomEvent(NEW_TASK_EVENT), 'tab-a')).toBeNull();
    });
  });
});
