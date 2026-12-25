import { describe, it, expect, vi } from 'vitest';
import { createBridgeListener, postTarget, type BridgeMethods } from './bridge';

const ORIGIN = 'http://localhost:3001';

function setup() {
  const frame = { postMessage: vi.fn() };
  const send = vi.fn();
  const methods = { 'terminal.send': send } as unknown as BridgeMethods;
  const listener = createBridgeListener({
    frame: () => frame as unknown as Window,
    origin: ORIGIN,
    methods,
  });
  const deliver = (data: unknown, from: { source?: unknown; origin?: string } = {}) =>
    listener({ data, source: frame, origin: ORIGIN, ...from } as unknown as MessageEvent);
  return { frame, send, deliver };
}

const call = { engy: 1, id: 1, method: 'terminal.send', params: { text: 'hi' } };

describe('mod bridge', () => {
  describe('accepted calls', () => {
    it('[FR-MODS-260] should run the method and answer to the mod origin', async () => {
      const { frame, send, deliver } = setup();

      await deliver(call);

      expect(send).toHaveBeenCalledWith({ text: 'hi', submit: false });
      expect(frame.postMessage).toHaveBeenCalledWith(
        { engy: 1, id: 1, ok: true, result: null },
        ORIGIN,
      );
    });

    it('should answer with the error of a failed method', async () => {
      const { frame, send, deliver } = setup();
      send.mockRejectedValue(new Error('No agent terminal. Open one.'));

      await deliver(call);

      expect(frame.postMessage).toHaveBeenCalledWith(
        { engy: 1, id: 1, ok: false, error: 'No agent terminal. Open one.' },
        ORIGIN,
      );
    });
  });

  describe('refusals', () => {
    it('[FR-MODS-260] should ignore a message from another window', async () => {
      const { frame, send, deliver } = setup();

      await deliver(call, { source: {} });

      expect(send).not.toHaveBeenCalled();
      expect(frame.postMessage).not.toHaveBeenCalled();
    });

    it('[FR-MODS-260] should ignore a message from another origin', async () => {
      const { frame, send, deliver } = setup();

      await deliver(call, { origin: 'https://evil.example' });

      expect(send).not.toHaveBeenCalled();
      expect(frame.postMessage).not.toHaveBeenCalled();
    });

    it('should ignore a message that is not an engy call', async () => {
      const { frame, deliver } = setup();

      await deliver({ type: 'webpackHotUpdate' });

      expect(frame.postMessage).not.toHaveBeenCalled();
    });

    it.each([
      ['an unknown method', { ...call, method: 'terminal.kill' }],
      ['bad params', { ...call, params: { text: 7 } }],
    ])('[FR-MODS-260] should refuse %s', async (_name, data) => {
      const { frame, send, deliver } = setup();

      await deliver(data);

      expect(send).not.toHaveBeenCalled();
      expect(frame.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1, ok: false, error: expect.stringContaining('/engy.js') }),
        ORIGIN,
      );
    });
  });
});

describe('mod bridge target event', () => {
  it('[FR-MODS-260] should send the target to the mod origin only', () => {
    const frame = { postMessage: vi.fn() };

    postTarget(frame as unknown as Window, ORIGIN, { sessionId: 'a', title: 'claude' });

    expect(frame.postMessage).toHaveBeenCalledWith(
      { engy: 1, event: 'target', data: { sessionId: 'a', title: 'claude' } },
      ORIGIN,
    );
  });
});
