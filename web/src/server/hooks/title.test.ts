import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { setupTestDb, type TestContext } from '../trpc/test-helpers';
import { terminalSessionHistory } from '../db/schema';
import { recordSessionStart } from '../ws/terminal-session-history';
import type { AppState, TerminalSessionMeta } from '../trpc/context';
import type { HookPayload } from './types';
import {
  handleStopTitle,
  handleNotificationAttention,
  handleClearAttention,
  clearAttention,
} from './title';

function baseMeta(overrides: Partial<TerminalSessionMeta> = {}): TerminalSessionMeta {
  return {
    scopeType: 'project',
    scopeLabel: 'my-project',
    workingDir: '/home/user/project',
    agentType: 'claude',
    workspaceSlug: 'ws-1',
    cols: 80,
    rows: 24,
    ...overrides,
  };
}

function stopPayload(overrides: Partial<HookPayload> = {}): HookPayload {
  return {
    session_id: 'claude-conv-1',
    hook_event_name: 'Stop',
    last_assistant_message: 'Fixed the flaky title test',
    ...overrides,
  };
}

function notificationPayload(overrides: Partial<HookPayload> = {}): HookPayload {
  return {
    session_id: 'claude-conv-1',
    hook_event_name: 'Notification',
    notification_type: 'permission_prompt',
    ...overrides,
  };
}

function userPromptSubmitPayload(overrides: Partial<HookPayload> = {}): HookPayload {
  return {
    session_id: 'claude-conv-1',
    hook_event_name: 'UserPromptSubmit',
    ...overrides,
  };
}

function openWs(): WebSocket {
  return { readyState: 1, send: vi.fn() } as unknown as WebSocket;
}

function makeState(sessionId: string, meta: TerminalSessionMeta): AppState {
  return {
    terminalSessionMeta: new Map([[sessionId, meta]]),
    terminalSessions: new Map(),
  } as AppState;
}

describe('hooks/title', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = setupTestDb();
    return () => ctx.cleanup();
  });

  describe('handleStopTitle', () => {
    it('[FR-TERMINAL-710] sets lastTitle and the history summary with no browser attached', () => {
      const sessionId = 'sess-1';
      const meta = baseMeta();
      const state = makeState(sessionId, meta);
      recordSessionStart(sessionId, meta);

      handleStopTitle(stopPayload(), meta, state, sessionId);

      expect(meta.lastTitle).toBe('Fixed the flaky title test');
      const rows = ctx.db.select().from(terminalSessionHistory).all();
      expect(rows).toHaveLength(1);
      expect(rows[0].summary).toBe('Fixed the flaky title test');
    });

    it('[FR-TERMINAL-710] keys the history summary by resumedFrom when the session was resumed', () => {
      const sessionId = 'sess-resumed';
      const meta = baseMeta({ resumedFrom: 'claude-conv-original' });
      const state = makeState(sessionId, meta);
      recordSessionStart(sessionId, meta);

      handleStopTitle(stopPayload(), meta, state, sessionId);

      const rows = ctx.db.select().from(terminalSessionHistory).all();
      expect(rows[0].sessionId).toBe('claude-conv-original');
      expect(rows[0].summary).toBe('Fixed the flaky title test');
    });

    it('[FR-TERMINAL-720] strips control characters from last_assistant_message before persisting', () => {
      const sessionId = 'sess-2';
      const meta = baseMeta();
      const state = makeState(sessionId, meta);
      recordSessionStart(sessionId, meta);

      handleStopTitle(
        stopPayload({ last_assistant_message: '\x07Done\x1bfixing bug\x00' }),
        meta,
        state,
        sessionId,
      );

      expect(meta.lastTitle).toBe('Donefixing bug');
    });

    it('[FR-TERMINAL-720] truncates a very long message at a code-point boundary', () => {
      const sessionId = 'sess-3';
      const meta = baseMeta();
      const state = makeState(sessionId, meta);
      recordSessionStart(sessionId, meta);
      // Surrogate-pair emoji repeated so a blind character-count slice would
      // split a pair — sanitizeOscTitle's own boundary check is exercised here.
      const longMessage = '🙂'.repeat(300);

      handleStopTitle(stopPayload({ last_assistant_message: longMessage }), meta, state, sessionId);

      // Truncated at exactly 256 UTF-16 units — a blind slice would land
      // mid-surrogate-pair and leave a lone (unpaired) trailing code unit.
      expect(meta.lastTitle).toBe('🙂'.repeat(128));
      expect(meta.lastTitle!.length).toBe(256);
    });

    it('[TG1 gate] ignores a Stop fired inside a subagent (same session_id, agent_id set)', () => {
      const sessionId = 'sess-4';
      const meta = baseMeta({ lastTitle: 'Original title' });
      const state = makeState(sessionId, meta);
      recordSessionStart(sessionId, meta);

      handleStopTitle(
        stopPayload({ agent_id: 'sub-1', last_assistant_message: 'Subagent internal reply' }),
        meta,
        state,
        sessionId,
      );

      expect(meta.lastTitle).toBe('Original title');
      const rows = ctx.db.select().from(terminalSessionHistory).all();
      expect(rows[0].summary).toBe('my-project');
    });

    it('pushes the derived title to every attached browser socket', () => {
      const sessionId = 'sess-5';
      const meta = baseMeta();
      const state = makeState(sessionId, meta);
      recordSessionStart(sessionId, meta);
      const ws = openWs();
      state.terminalSessions.set(sessionId, new Set([ws]));

      handleStopTitle(stopPayload(), meta, state, sessionId);

      expect(ws.send).toHaveBeenCalledWith(
        JSON.stringify({ t: 'title', sessionId, title: 'Fixed the flaky title test' }),
      );
    });

    it('[FR-TERMINAL-2310] broadcasts a retitled sessions change so the board refreshes', () => {
      const events: unknown[] = [];
      ctx.state.fileChangeListeners.add({
        readyState: 1,
        OPEN: 1,
        send: (data: string) => {
          const event = JSON.parse(data) as { type: string; payload: unknown };
          if (event.type === 'TERMINAL_SESSIONS_CHANGE') events.push(event.payload);
        },
      } as unknown as WebSocket);
      const sessionId = 'sess-retitle';
      const meta = baseMeta({ groupKey: 'ws-1/initial' });
      recordSessionStart(sessionId, meta);

      handleStopTitle(stopPayload(), meta, makeState(sessionId, meta), sessionId);

      expect(events).toEqual([{ action: 'retitled', sessionId, groupKey: 'ws-1/initial' }]);
    });

    it('is a no-op when the browser echoes the derived title back (matches meta.lastTitle)', () => {
      const sessionId = 'sess-6';
      const meta = baseMeta({ lastTitle: 'Fixed the flaky title test' });
      const state = makeState(sessionId, meta);
      recordSessionStart(sessionId, meta);
      const ws = openWs();
      state.terminalSessions.set(sessionId, new Set([ws]));

      handleStopTitle(stopPayload(), meta, state, sessionId);

      expect(ws.send).not.toHaveBeenCalled();
      const rows = ctx.db.select().from(terminalSessionHistory).all();
      // Summary was never touched by this call — still the recordSessionStart default.
      expect(rows[0].summary).toBe('my-project');
    });

    it('does nothing when last_assistant_message is missing', () => {
      const sessionId = 'sess-7';
      const meta = baseMeta();
      const state = makeState(sessionId, meta);

      handleStopTitle(stopPayload({ last_assistant_message: undefined }), meta, state, sessionId);

      expect(meta.lastTitle).toBeUndefined();
    });
  });

  describe('handleNotificationAttention', () => {
    it.each(['permission_prompt', 'agent_needs_input', 'elicitation_dialog'])(
      '[FR-TERMINAL-730] sets needsAttention for %s',
      (notification_type) => {
        const sessionId = 'sess-8';
        const meta = baseMeta();
        const state = makeState(sessionId, meta);

        handleNotificationAttention(
          notificationPayload({ notification_type }),
          meta,
          state,
          sessionId,
        );

        expect(meta.needsAttention).toBe(true);
      },
    );

    it('[FR-TERMINAL-730] ignores an unrecognised notification_type, leaving attention unset', () => {
      const sessionId = 'sess-9';
      const meta = baseMeta();
      const state = makeState(sessionId, meta);

      handleNotificationAttention(
        notificationPayload({ notification_type: 'idle_prompt' }),
        meta,
        state,
        sessionId,
      );

      expect(meta.needsAttention).toBeUndefined();
    });

    it('[FR-TERMINAL-730] ignores a missing notification_type rather than guessing', () => {
      const sessionId = 'sess-10';
      const meta = baseMeta();
      const state = makeState(sessionId, meta);

      handleNotificationAttention(
        notificationPayload({ notification_type: undefined }),
        meta,
        state,
        sessionId,
      );

      expect(meta.needsAttention).toBeUndefined();
    });

    it('[TG1 gate] ignores a Notification fired inside a subagent', () => {
      const sessionId = 'sess-11';
      const meta = baseMeta();
      const state = makeState(sessionId, meta);

      handleNotificationAttention(
        notificationPayload({ agent_id: 'sub-1' }),
        meta,
        state,
        sessionId,
      );

      expect(meta.needsAttention).toBeUndefined();
    });

    describe('TERMINAL_ATTENTION broadcast', () => {
      function captureAttentionEvents(): unknown[] {
        const events: unknown[] = [];
        ctx.state.fileChangeListeners.add({
          readyState: 1,
          OPEN: 1,
          send: (data: string) => {
            const event = JSON.parse(data) as { type: string; payload: unknown };
            if (event.type === 'TERMINAL_ATTENTION') events.push(event.payload);
          },
        } as unknown as WebSocket);
        return events;
      }

      it('[FR-TERMINAL-1300] broadcasts the session label, scope and hook message when attention turns on', () => {
        const events = captureAttentionEvents();
        const sessionId = 'sess-notify';
        const meta = baseMeta({ projectSlug: 'initial', lastTitle: 'Fixing the build' });

        handleNotificationAttention(
          notificationPayload({ message: 'Claude needs your permission to use Bash' }),
          meta,
          makeState(sessionId, meta),
          sessionId,
        );

        expect(events).toEqual([
          {
            sessionId,
            sessionWorkspaceSlug: 'ws-1',
            projectSlug: 'initial',
            label: 'Fixing the build',
            message: 'Claude needs your permission to use Bash',
          },
        ]);
      });

      it('[FR-TERMINAL-1300] prefers the renamed label over the title and scope label', () => {
        const events = captureAttentionEvents();
        const meta = baseMeta({ renamedLabel: 'api worker', lastTitle: 'Fixing the build' });

        handleNotificationAttention(notificationPayload(), meta, makeState('s', meta), 's');

        expect(events).toEqual([expect.objectContaining({ label: 'api worker' })]);
      });

      it('[FR-TERMINAL-1300] falls back to the scope label and omits a missing message', () => {
        const events = captureAttentionEvents();
        const meta = baseMeta();

        handleNotificationAttention(notificationPayload(), meta, makeState('s', meta), 's');

        expect(events).toEqual([expect.objectContaining({ label: 'my-project' })]);
        expect(events[0]).not.toHaveProperty('message');
      });

      it('[FR-TERMINAL-1300] does not broadcast again while attention is already set', () => {
        const events = captureAttentionEvents();
        const meta = baseMeta({ needsAttention: true });

        handleNotificationAttention(notificationPayload(), meta, makeState('s', meta), 's');

        expect(events).toEqual([]);
      });

      it('[FR-TERMINAL-1300] does not broadcast for a notification type that is not an attention type', () => {
        const events = captureAttentionEvents();
        const meta = baseMeta();

        handleNotificationAttention(
          notificationPayload({ notification_type: 'idle_prompt' }),
          meta,
          makeState('s', meta),
          's',
        );

        expect(events).toEqual([]);
      });
    });
  });

  describe('attentionMessage', () => {
    it('[FR-TERMINAL-2080] stores the notification message while attention is set', () => {
      const meta = baseMeta();
      const state = makeState('sess-msg', meta);

      handleNotificationAttention(
        notificationPayload({ message: 'Claude needs your permission to use Bash' }),
        meta,
        state,
        'sess-msg',
      );

      expect(meta.attentionMessage).toBe('Claude needs your permission to use Bash');
    });

    it('[FR-TERMINAL-2080] replaces the message on a later prompt while attention stays set', () => {
      const meta = baseMeta({ needsAttention: true, attentionMessage: 'first' });
      const state = makeState('sess-msg', meta);

      handleNotificationAttention(
        notificationPayload({ message: 'second' }),
        meta,
        state,
        'sess-msg',
      );

      expect(meta.attentionMessage).toBe('second');
    });

    it('[FR-TERMINAL-2080] clears the message when attention clears', () => {
      const meta = baseMeta({ needsAttention: true, attentionMessage: 'Allow Bash?' });
      const state = makeState('sess-msg', meta);

      handleClearAttention(userPromptSubmitPayload(), meta, state, 'sess-msg');

      expect(meta.attentionMessage).toBeUndefined();
    });
  });

  describe('handleClearAttention', () => {
    it('[FR-TERMINAL-730] clears needsAttention on Stop', () => {
      const sessionId = 'sess-14';
      const meta = baseMeta({ needsAttention: true });
      const state = makeState(sessionId, meta);

      handleClearAttention(stopPayload(), meta, state, sessionId);

      expect(meta.needsAttention).toBe(false);
    });

    it('[FR-TERMINAL-730] clears needsAttention on UserPromptSubmit', () => {
      const sessionId = 'sess-15';
      const meta = baseMeta({ needsAttention: true });
      const state = makeState(sessionId, meta);

      handleClearAttention(userPromptSubmitPayload(), meta, state, sessionId);

      expect(meta.needsAttention).toBe(false);
    });

    it('[TG1 gate] ignores a Stop fired inside a subagent, leaving attention set', () => {
      const sessionId = 'sess-16';
      const meta = baseMeta({ needsAttention: true });
      const state = makeState(sessionId, meta);

      handleClearAttention(stopPayload({ agent_id: 'sub-1' }), meta, state, sessionId);

      expect(meta.needsAttention).toBe(true);
    });

    it('is a no-op when attention was never set', () => {
      const sessionId = 'sess-17';
      const meta = baseMeta();
      const state = makeState(sessionId, meta);

      handleClearAttention(stopPayload(), meta, state, sessionId);

      expect(meta.needsAttention).toBeFalsy();
    });
  });

  describe('clearAttention', () => {
    it('[FR-TERMINAL-730] clears needsAttention for the browser focus ack path', () => {
      const sessionId = 'sess-18';
      const meta = baseMeta({ needsAttention: true });
      const state = makeState(sessionId, meta);

      clearAttention(state, sessionId);

      expect(meta.needsAttention).toBe(false);
    });

    it('does nothing for an unknown session id', () => {
      const state = makeState('sess-19', baseMeta());

      expect(() => clearAttention(state, 'not-a-real-session')).not.toThrow();
    });
  });
});
