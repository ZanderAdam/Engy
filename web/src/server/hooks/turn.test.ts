import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setupTestDb, type TestContext } from '../trpc/test-helpers';
import { applyActivityState, handleStopActivity } from './activity';
import { addSession, fakeDaemon, hookPayload } from './test-helpers';
import { handleSessionTitle } from './title';
import {
  handleToolResumed,
  handleTurnComplete,
  handleTurnStart,
  isNewAgentProcess,
  resetTurnTracking,
} from './turn';

describe('hooks/turn', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = setupTestDb();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  describe('turn events', () => {
    it('[FR-TERMINAL-2160] should set active on TurnStart and keep the done state of Stop', () => {
      const meta = addSession(ctx.state, 's1');

      handleTurnStart(hookPayload('TurnStart'), meta, ctx.state, 's1');
      expect(meta).toMatchObject({ activityState: 'active', turnDriven: true, turnRunning: true });

      handleStopActivity(hookPayload('Stop'), meta, ctx.state, 's1');
      handleTurnComplete(hookPayload('TurnComplete', { reason: 'answer' }), meta, ctx.state, 's1');
      expect(meta).toMatchObject({
        activityState: 'done',
        turnRunning: false,
        lastTurnEnd: 'answer',
      });
    });

    it('[FR-TERMINAL-2160] should end the running turn on Stop even when TurnComplete is lost', () => {
      const meta = addSession(ctx.state, 's1');
      handleTurnStart(hookPayload('TurnStart'), meta, ctx.state, 's1');

      handleStopActivity(hookPayload('Stop'), meta, ctx.state, 's1');
      applyActivityState(ctx.state, 's1', 'idle', 'user');

      expect(meta).toMatchObject({ activityState: 'idle', turnRunning: false });
    });

    it('[FR-TERMINAL-2160] should set idle when the user interrupted the turn', () => {
      const meta = addSession(ctx.state, 's1');
      handleTurnStart(hookPayload('TurnStart'), meta, ctx.state, 's1');

      handleTurnComplete(hookPayload('TurnComplete', { reason: 'aborted' }), meta, ctx.state, 's1');

      expect(meta).toMatchObject({ activityState: 'idle', lastTurnEnd: 'aborted' });
    });

    it.each(['waiting', 'active'] as const)(
      '[FR-TERMINAL-2160] should set idle when an answer ends a %s turn with no Stop',
      (activityState) => {
        const meta = addSession(ctx.state, 's1');
        handleTurnStart(hookPayload('TurnStart'), meta, ctx.state, 's1');
        applyActivityState(ctx.state, 's1', activityState, 'hook');
        meta.needsAttention = true;

        handleTurnComplete(
          hookPayload('TurnComplete', { reason: 'answer' }),
          meta,
          ctx.state,
          's1',
        );

        expect(meta).toMatchObject({
          activityState: 'idle',
          needsAttention: false,
          turnRunning: false,
        });
      },
    );

    it('[FR-TERMINAL-2160] should keep an error or refusal as done with its reason', () => {
      const meta = addSession(ctx.state, 's1');

      handleTurnComplete(hookPayload('TurnComplete', { reason: 'refusal' }), meta, ctx.state, 's1');

      expect(meta).toMatchObject({ activityState: 'done', lastTurnEnd: 'refusal' });
    });

    it('[FR-TERMINAL-2160] should read an unknown reason as an answer', () => {
      const meta = addSession(ctx.state, 's1');

      handleTurnComplete(hookPayload('TurnComplete', { reason: 'bogus' }), meta, ctx.state, 's1');

      expect(meta.lastTurnEnd).toBe('answer');
    });
  });

  describe('relay inference for a turn-driven session', () => {
    it('[FR-TERMINAL-2170] should ignore relay activity once turn events arrive', () => {
      const meta = addSession(ctx.state, 's1');
      handleTurnStart(hookPayload('TurnStart'), meta, ctx.state, 's1');
      meta.lastHookAt = 0;

      applyActivityState(ctx.state, 's1', 'done', 'relay');

      expect(meta.activityState).toBe('active');
    });

    it('[FR-TERMINAL-2170] should heal a turn end lost while the server was away', () => {
      const meta = addSession(ctx.state, 's1');
      handleTurnStart(hookPayload('TurnStart'), meta, ctx.state, 's1');

      applyActivityState(ctx.state, 's1', 'done', 'heal');

      expect(meta).toMatchObject({ activityState: 'done', turnRunning: false });
    });

    it('[FR-TERMINAL-2170] should not let the heal bring back done over an idle session', () => {
      const meta = addSession(ctx.state, 's1');
      handleTurnComplete(hookPayload('TurnComplete', { reason: 'aborted' }), meta, ctx.state, 's1');

      applyActivityState(ctx.state, 's1', 'done', 'heal');

      expect(meta.activityState).toBe('idle');
    });

    it('[FR-TERMINAL-2170] should not idle a running turn on a focus ack', () => {
      const meta = addSession(ctx.state, 's1');
      handleTurnStart(hookPayload('TurnStart'), meta, ctx.state, 's1');

      applyActivityState(ctx.state, 's1', 'idle', 'user');

      expect(meta.activityState).toBe('active');
    });

    it('[FR-TERMINAL-2170] should let relay inference apply again for a new agent process', () => {
      const meta = addSession(ctx.state, 's1');
      handleTurnStart(hookPayload('TurnStart'), meta, ctx.state, 's1');
      meta.lastHookAt = 0;

      expect(isNewAgentProcess(hookPayload('SessionStart', { source: 'resume' }))).toBe(true);
      expect(isNewAgentProcess(hookPayload('SessionStart', { source: 'compact' }))).toBe(false);
      resetTurnTracking(meta);
      applyActivityState(ctx.state, 's1', 'done', 'relay');

      expect(meta.activityState).toBe('done');
    });
  });

  describe('handleToolResumed', () => {
    it('[FR-TERMINAL-2180] should return a waiting turn to active once a tool ran', () => {
      const meta = addSession(ctx.state, 's1');
      handleTurnStart(hookPayload('TurnStart'), meta, ctx.state, 's1');
      applyActivityState(ctx.state, 's1', 'waiting', 'hook');
      meta.needsAttention = true;

      handleToolResumed(hookPayload('PostToolUse'), meta, ctx.state, 's1');

      expect(meta).toMatchObject({ activityState: 'active', needsAttention: false });
    });

    it('[FR-TERMINAL-2180] should ignore a subagent tool and a session with no running turn', () => {
      const meta = addSession(ctx.state, 's1');
      handleTurnStart(hookPayload('TurnStart'), meta, ctx.state, 's1');
      applyActivityState(ctx.state, 's1', 'waiting', 'hook');

      handleToolResumed(hookPayload('PostToolUse', { agent_id: 'sub' }), meta, ctx.state, 's1');
      expect(meta.activityState).toBe('waiting');

      meta.turnRunning = false;
      handleToolResumed(hookPayload('PostToolUse'), meta, ctx.state, 's1');
      expect(meta.activityState).toBe('waiting');
    });
  });

  describe('handleSessionTitle', () => {
    it("[FR-TERMINAL-2190] should store Claude's session title, cleaned", () => {
      const meta = addSession(ctx.state, 's1');

      handleSessionTitle(
        hookPayload('UserPromptSubmit', { session_title: '  Fix the\u0007 badge  ' }),
        meta,
        ctx.state,
        's1',
      );

      expect(meta.sessionTitle).toBe('Fix the badge');
    });

    it('[FR-TERMINAL-2190] should ignore a missing title and a subagent event', () => {
      const meta = addSession(ctx.state, 's1');
      meta.sessionTitle = 'Kept';

      handleSessionTitle(hookPayload('UserPromptSubmit'), meta, ctx.state, 's1');
      handleSessionTitle(
        hookPayload('UserPromptSubmit', { session_title: 'Sub', agent_id: 'a' }),
        meta,
        ctx.state,
        's1',
      );

      expect(meta.sessionTitle).toBe('Kept');
    });
  });

  it('[FR-TERMINAL-2110] should ack the daemon when an interrupt sets idle', () => {
    const daemon = fakeDaemon();
    ctx.state.terminalDaemon = daemon.ws;
    const meta = addSession(ctx.state, 's1');

    handleTurnComplete(hookPayload('TurnComplete', { reason: 'aborted' }), meta, ctx.state, 's1');

    expect(daemon.sent.map((m) => JSON.parse(m).t)).toContain('ack');
  });
});
