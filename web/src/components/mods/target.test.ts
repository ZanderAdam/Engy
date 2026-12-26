// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { pasteIntoTerminal, resolveModTarget, sendToTarget } from './target';

const groupKey = 'project:ws:game';
const agent = (sessionId: string, group = groupKey) => ({
  sessionId,
  description: `agent ${sessionId}`,
  groupKey: group,
});

describe('mod terminal target', () => {
  describe('resolve', () => {
    it('[FR-MODS-280] should use the active agent terminal', () => {
      const result = resolveModTarget({
        active: { sessionId: 'a', agent: true, title: 'claude' },
        recent: ['b'],
        agents: [agent('b')],
        groupKey,
      });

      expect(result).toEqual({ target: { sessionId: 'a', title: 'claude' } });
    });

    it('[FR-MODS-280] should refuse an active plain shell, also with a recent agent', () => {
      const result = resolveModTarget({
        active: { sessionId: 'sh', agent: false, title: 'shell' },
        recent: ['b'],
        agents: [agent('b')],
        groupKey,
      });

      expect(result).toMatchObject({ target: null, reason: expect.stringContaining('shell') });
    });

    it('[FR-MODS-280] should fall back to the last focused agent, in a dock to reveal', () => {
      const result = resolveModTarget({
        active: null,
        recent: ['closed', 'b'],
        agents: [agent('b')],
        groupKey,
      });

      expect(result).toEqual({ target: { sessionId: 'b', title: 'agent b' }, hiddenIn: groupKey });
    });

    it('[FR-MODS-280] should skip agents that the docks of this tab cannot open', () => {
      const result = resolveModTarget({
        active: null,
        recent: ['worktree', 'other', 'shell'],
        agents: [
          agent('worktree', `${groupKey}:wt:feat`),
          agent('other', 'project:ws:engine'),
          agent('shell', `shell:${groupKey}`),
        ],
        groupKey,
      });

      expect(result).toMatchObject({ target: { sessionId: 'shell' } });
    });

    it('[FR-MODS-280] should refuse an active terminal whose agent ended', () => {
      const result = resolveModTarget({
        active: { sessionId: 'a', agent: true, title: 'claude' },
        recent: [],
        agents: [{ ...agent('a'), agentExited: true }],
        groupKey,
      });

      expect(result).toMatchObject({ target: null, reason: expect.stringContaining('has ended') });
    });

    it('should skip a recent terminal whose agent ended', () => {
      const result = resolveModTarget({
        active: null,
        recent: ['a', 'b'],
        agents: [{ ...agent('a'), agentExited: true }, agent('b')],
        groupKey,
      });

      expect(result).toMatchObject({ target: { sessionId: 'b' } });
    });

    it('[FR-MODS-280] should ask for an agent terminal when there is none', () => {
      const result = resolveModTarget({ active: null, recent: [], agents: [agent('b')], groupKey });

      expect(result).toMatchObject({
        target: null,
        reason: expect.stringContaining('Open an agent terminal'),
      });
    });
  });

  describe('send', () => {
    const send = (submit: boolean, directSubmit: boolean, hiddenIn?: string) => {
      const reveal = vi.fn();
      const submitText = vi.fn();
      const pasteText = vi.fn();
      const done = sendToTarget({
        text: 'hi',
        submit,
        directSubmit,
        resolve: () => ({ target: { sessionId: 'a', title: 'claude' }, hiddenIn }),
        reveal,
        submitText,
        pasteText,
      });
      return { done, submitText, pasteText, reveal };
    };

    it('[FR-MODS-300] should refuse a submit without directSubmit, and name the field', async () => {
      const { done, submitText, pasteText } = send(true, false);

      await expect(done).rejects.toThrow('directSubmit');
      expect(submitText).not.toHaveBeenCalled();
      expect(pasteText).not.toHaveBeenCalled();
    });

    it('should submit with directSubmit', async () => {
      const { done, submitText } = send(true, true);
      await done;

      expect(submitText).toHaveBeenCalledWith('a', 'hi');
    });

    it('[FR-MODS-290] should reveal a hidden dock before the send', async () => {
      const { done, submitText, reveal } = send(true, true, groupKey);
      await done;

      expect(reveal).toHaveBeenCalledWith('a', groupKey);
      expect(reveal.mock.invocationCallOrder[0]).toBeLessThan(
        submitText.mock.invocationCallOrder[0],
      );
    });

    it('[FR-MODS-290] should paste without directSubmit', async () => {
      const { done, pasteText } = send(false, false);
      await done;

      expect(pasteText).toHaveBeenCalledWith('a', 'hi');
    });
  });

  describe('paste', () => {
    const writes: string[] = [];
    let ready = true;
    let open = true;
    const manager = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail.resolveOnly) detail.ready = ready;
      else {
        detail.written = open;
        if (open) writes.push(detail.context);
      }
    };
    window.addEventListener('terminal:inject', manager);

    afterEach(() => {
      writes.length = 0;
      ready = true;
      open = true;
      vi.useRealTimers();
    });

    it('[FR-MODS-290] should paste line breaks as a bracketed paste without Enter', async () => {
      await pasteIntoTerminal('a', 'one\ntwo\x1b[201~', vi.fn());

      expect(writes).toEqual(['\x1b[200~one\rtwo[201~\x1b[201~']);
    });

    it('should open a terminal that is not mounted, then paste once', async () => {
      vi.useFakeTimers();
      ready = false;
      const reveal = vi.fn();

      const done = pasteIntoTerminal('a', 'hi', reveal);
      await vi.advanceTimersByTimeAsync(300);
      expect(writes).toEqual([]);
      ready = true;
      await vi.advanceTimersByTimeAsync(100);
      await done;

      expect(reveal).toHaveBeenCalledWith('a');
      expect(writes).toHaveLength(1);
    });

    it('[FR-MEDIA-340] should wait for an open socket before it reports a paste', async () => {
      vi.useFakeTimers();
      open = false;

      let done = false;
      const paste = pasteIntoTerminal('a', 'hi', vi.fn()).then(() => (done = true));
      await vi.advanceTimersByTimeAsync(300);
      expect(done).toBe(false);
      open = true;
      await vi.advanceTimersByTimeAsync(100);
      await paste;

      expect(writes).toHaveLength(1);
    });

    it('[FR-MEDIA-340] should fail when the socket stays closed', async () => {
      vi.useFakeTimers();
      open = false;

      const done = expect(pasteIntoTerminal('a', 'hi', vi.fn())).rejects.toThrow('did not connect');
      await vi.advanceTimersByTimeAsync(11_000);
      await done;
    });

    it('[FR-MODS-290] should fail when the terminal does not connect', async () => {
      vi.useFakeTimers();
      ready = false;

      const done = expect(pasteIntoTerminal('a', 'hi', vi.fn())).rejects.toThrow('did not connect');
      await vi.advanceTimersByTimeAsync(11_000);
      await done;

      expect(writes).toEqual([]);
    });
  });
});
