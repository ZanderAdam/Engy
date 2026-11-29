import { describe, expect, it } from 'vitest';
import type { TerminalScope } from './types';
import {
  canServeTerminalOpen,
  PENDING_OPEN_TIMEOUT_MS,
  requestTerminalOpen,
  takeTerminalOpen,
} from './pending-terminal-open';

describe('pending terminal open', () => {
  describe('takeTerminalOpen', () => {
    it('[FR-TERMINAL-2060] should serve a request once for its group key', () => {
      requestTerminalOpen('project:engy:initial', 0);

      expect(takeTerminalOpen('project:other:initial', 1)).toBe(false);
      expect(takeTerminalOpen('project:engy:initial', 1)).toBe(true);
      expect(takeTerminalOpen('project:engy:initial', 2)).toBe(false);
    });

    it('[FR-TERMINAL-2060] should let a request lapse after the timeout', () => {
      requestTerminalOpen('project:engy:late', 0);

      expect(takeTerminalOpen('project:engy:late', PENDING_OPEN_TIMEOUT_MS)).toBe(false);
    });
  });

  describe('canServeTerminalOpen', () => {
    const scope: TerminalScope = {
      scopeType: 'project',
      scopeLabel: 'project: initial',
      workingDir: '/ws/projects/initial',
      groupKey: 'project:engy:initial',
      workspaceSlug: 'engy',
      projectSlug: 'initial',
      projectId: 2,
    };
    const ready = {
      receivesExternalEvents: true,
      sessionsRestored: true,
      tabActive: true,
      scope,
    };

    it('[FR-TERMINAL-2060] should serve a ready, on-screen dock with a loaded project', () => {
      expect(canServeTerminalOpen(ready)).toBe(true);
    });

    it.each([
      ['the dock is the shell dock', { receivesExternalEvents: false }],
      ['the sessions are not restored', { sessionsRestored: false }],
      ['the tab is not on screen', { tabActive: false }],
      ['there is no scope', { scope: undefined }],
      ['the workspace has not loaded', { scope: { ...scope, workingDir: '' } }],
      ['the project has not loaded', { scope: { ...scope, projectId: undefined } }],
    ])('[FR-TERMINAL-2060] should wait while %s', (_case, change) => {
      expect(canServeTerminalOpen({ ...ready, ...change })).toBe(false);
    });

    it('[FR-TERMINAL-2060] should serve a loaded workspace scope', () => {
      const workspaceScope = { ...scope, scopeType: 'workspace' as const, projectId: undefined };
      expect(canServeTerminalOpen({ ...ready, scope: workspaceScope })).toBe(true);
    });
  });
});
