import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { buildEngyJs } from './engy-js';

const ENGY_ORIGIN = 'http://localhost:3000';

interface Sent {
  message: { engy: 1; id: string; method: string; params: Record<string, unknown> };
  origin: string;
}

interface Engy {
  context(): Promise<unknown>;
  terminal: { send(text: string, options?: { submit?: boolean }): Promise<unknown> };
  files: {
    read(path: string, options?: { as?: string }): Promise<unknown>;
    write(path: string, content: unknown): Promise<void>;
  };
  onTarget(listener: (target: unknown) => void): () => void;
}

function loadPage({ framed = true } = {}) {
  const sent: Sent[] = [];
  let listener: (event: unknown) => void = () => {};
  const parent = {
    postMessage: (message: Sent['message'], origin: string) => sent.push({ message, origin }),
  };
  const window: Record<string, unknown> = {
    addEventListener: (_type: string, next: typeof listener) => (listener = next),
  };
  window.parent = framed ? parent : window;
  vm.runInNewContext(buildEngyJs(ENGY_ORIGIN), {
    window,
    setTimeout,
    clearTimeout,
    atob,
    btoa,
    Blob,
    TextEncoder,
    TextDecoder,
    ArrayBuffer,
    Uint8Array,
  });
  return {
    engy: window.engy as Engy,
    sent,
    receive: (data: object, { source = parent as unknown, origin = ENGY_ORIGIN } = {}) =>
      listener({ source, origin, data: { engy: 1, ...data } }),
  };
}

describe('engy.js', () => {
  it('[FR-MODS-250] should post a call to the Engy origin and resolve with the answer', async () => {
    const page = loadPage();

    const call = page.engy.terminal.send('hi', { submit: true });
    const [{ message, origin }] = page.sent;
    page.receive({ id: message.id, ok: true, result: 'done' });

    expect(origin).toBe(ENGY_ORIGIN);
    expect(message).toMatchObject({ method: 'terminal.send', params: { submit: true } });
    await expect(call).resolves.toBe('done');
  });

  it('[FR-MODS-250] should ignore an answer from another window or origin', async () => {
    const page = loadPage();
    const call = page.engy.context();
    const { id } = page.sent[0].message;

    page.receive({ id, ok: true, result: 'fake' }, { origin: 'http://evil.test' });
    page.receive({ id, ok: true, result: 'fake' }, { source: {} });
    page.receive({ id, ok: false, error: 'Open an agent terminal.' });

    await expect(call).rejects.toThrow('Open an agent terminal.');
  });

  it('[FR-MODS-250] should reject after 30 seconds without an answer, and 120 for files', async () => {
    vi.useFakeTimers();
    const page = loadPage();
    const context = expect(page.engy.context()).rejects.toThrow('in 30 s');
    const read = expect(page.engy.files.read('a.txt')).rejects.toThrow('in 120 s');

    await vi.advanceTimersByTimeAsync(120_000);
    vi.useRealTimers();

    await context;
    await read;
  });

  it('should decode a read file and encode a written one', async () => {
    const page = loadPage();
    const read = page.engy.files.read('a.json', { as: 'json' });
    page.receive({
      id: page.sent[0].message.id,
      ok: true,
      result: { base64: Buffer.from('{"é":1}').toString('base64') },
    });

    await expect(read).resolves.toEqual({ é: 1 });
    void page.engy.files.write('b.txt', 'é');
    await vi.waitFor(() => expect(page.sent).toHaveLength(2));
    expect(page.sent[1].message.params).toEqual({
      path: 'b.txt',
      base64: Buffer.from('é').toString('base64'),
    });
  });

  it('should give target events to listeners', () => {
    const page = loadPage();
    const listener = vi.fn();
    page.engy.onTarget(listener);

    page.receive({ event: 'target', data: { sessionId: 's' } });

    expect(listener).toHaveBeenCalledWith({ sessionId: 's' });
  });

  it('[FR-MODS-250] should reject calls outside an Engy frame', async () => {
    const page = loadPage({ framed: false });

    await expect(page.engy.context()).rejects.toThrow('not open in Engy');
  });
});
