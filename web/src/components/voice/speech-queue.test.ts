// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { CHIME_URL, SpeechQueue, playViaAudio, speakUrl, speechUrls } from './speech-queue';

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('SpeechQueue', () => {
  // The whole reason this class exists: an action acknowledgement and an
  // agent's speak call can land in the same instant, and two voices at once
  // are unintelligible.
  it('should play one utterance at a time, in order', async () => {
    const playing: string[] = [];
    const gates = [deferred(), deferred()];
    let index = 0;

    const queue = new SpeechQueue({
      play: (url) => {
        playing.push(url);
        return gates[index++].promise;
      },
    });

    queue.enqueue('first');
    queue.enqueue('second');
    await Promise.resolve();

    expect(playing).toEqual(['first']);

    gates[0].resolve();
    await vi.waitFor(() => expect(playing).toEqual(['first', 'second']));
  });

  // Without this the items of a status readout run together: the voice's own
  // longest pause is ~0.15s regardless of punctuation.
  it('should wait between utterances, but not after the last', async () => {
    const events: string[] = [];
    const queue = new SpeechQueue({
      gapMs: 200,
      play: async (url) => {
        events.push(`play:${url}`);
      },
      wait: async (ms) => {
        events.push(`wait:${ms}`);
      },
    });

    queue.enqueue('a');
    queue.enqueue('b');
    queue.enqueue('c');

    await vi.waitFor(() => expect(events).toHaveLength(5));
    expect(events).toEqual(['play:a', 'wait:200', 'play:b', 'wait:200', 'play:c']);
  });

  it('should not wait at all for a single utterance', async () => {
    const wait = vi.fn(async () => {});
    const queue = new SpeechQueue({ gapMs: 200, play: async () => {}, wait });
    queue.enqueue('only');
    await vi.waitFor(() => expect(queue.size).toBe(0));
    expect(wait).not.toHaveBeenCalled();
  });

  it('should still gap after an utterance that failed', async () => {
    const wait = vi.fn(async () => {});
    const queue = new SpeechQueue({
      gapMs: 200,
      play: async (url) => {
        if (url === 'bad') throw new Error('boom');
      },
      wait,
      onError: () => {},
    });

    queue.enqueue('bad');
    queue.enqueue('good');

    await vi.waitFor(() => expect(queue.size).toBe(0));
    expect(wait).toHaveBeenCalledWith(200);
  });

  it('should ignore an empty url', () => {
    const play = vi.fn(async () => {});
    const queue = new SpeechQueue({ play });
    queue.enqueue('');
    expect(play).not.toHaveBeenCalled();
  });

  // One failure must not strand everything queued behind it.
  it('should keep draining after an utterance fails', async () => {
    const played: string[] = [];
    const errors: string[] = [];
    const queue = new SpeechQueue({
      play: async (url) => {
        if (url === 'bad') throw new Error('boom');
        played.push(url);
      },
      onError: (m) => errors.push(m),
    });

    queue.enqueue('bad');
    queue.enqueue('good');

    await vi.waitFor(() => expect(played).toEqual(['good']));
    expect(errors).toEqual(['boom']);
  });

  it('should drop queued utterances on clear', async () => {
    const played: string[] = [];
    const gate = deferred();
    let first = true;
    const queue = new SpeechQueue({
      play: async (url) => {
        played.push(url);
        if (first) {
          first = false;
          await gate.promise;
        }
      },
    });

    queue.enqueue('one');
    queue.enqueue('two');
    await Promise.resolve();
    queue.clear();
    gate.resolve();

    await vi.waitFor(() => expect(queue.size).toBe(0));
    expect(played).toEqual(['one']);
  });
});

describe('speakUrl', () => {
  it('should encode text and workspace as query parameters', () => {
    const url = speakUrl('my ws', 'Focused build & test?');
    expect(url.startsWith('/api/voice/speak?')).toBe(true);
    const params = new URLSearchParams(url.split('?')[1]);
    expect(params.get('workspace')).toBe('my ws');
    expect(params.get('text')).toBe('Focused build & test?');
  });

  it('should carry the chosen voice', () => {
    const url = speakUrl('ws', 'Hello.', 'alan');
    const params = new URLSearchParams(url.split('?')[1]);
    expect(params.get('voice')).toBe('alan');
  });
});

describe('speechUrls', () => {
  it('should give one utterance per non-empty line', () => {
    const urls = speechUrls('ws', 'Build passed.\n\n  Tests passed.  ');
    expect(urls).toEqual([speakUrl('ws', 'Build passed.'), speakUrl('ws', 'Tests passed.')]);
  });

  it('should lead with one chime when asked, however many lines follow', () => {
    const urls = speechUrls('ws', 'One.\nTwo.', { chime: true });
    expect(urls).toEqual([CHIME_URL, speakUrl('ws', 'One.'), speakUrl('ws', 'Two.')]);
  });

  it('should not chime when there is nothing to say', () => {
    expect(speechUrls('ws', ' \n ', { chime: true })).toEqual([]);
  });

  it('should carry the chosen voice on every utterance', () => {
    const urls = speechUrls('ws', 'One.\nTwo.', { voiceId: 'alan' });
    expect(urls).toEqual([speakUrl('ws', 'One.', 'alan'), speakUrl('ws', 'Two.', 'alan')]);
  });
});

describe('playViaAudio', () => {
  const { createObjectURL, revokeObjectURL } = URL;

  class FakeAudio {
    static created: FakeAudio[] = [];
    playbackRate = 1;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly src: string) {
      FakeAudio.created.push(this);
    }
    play() {
      queueMicrotask(() => this.onended?.());
      return Promise.resolve();
    }
  }

  function stubPlayback(response: Response) {
    FakeAudio.created = [];
    const fetchMock = vi.fn(async () => response);
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('Audio', FakeAudio);
    URL.createObjectURL = vi.fn(() => 'blob:speech');
    URL.revokeObjectURL = vi.fn();
    return fetchMock;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    localStorage.clear();
  });

  it('should fetch the reply with the auth token and play it from a blob URL', async () => {
    localStorage.setItem('engy-auth-token', 'browser-token-0123456789');
    const fetchMock = stubPlayback(new Response(new Blob(['wav'])));

    await playViaAudio('/api/voice/speak?text=hi');

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).get('x-engy-token')).toBe('browser-token-0123456789');
    expect(FakeAudio.created[0]?.src).toBe('blob:speech');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:speech');
  });

  it('should reject without playing when the server refuses the request', async () => {
    stubPlayback(new Response('{}', { status: 401 }));

    await expect(playViaAudio('/api/voice/speak?text=hi')).rejects.toThrow(/401/);
    expect(FakeAudio.created).toHaveLength(0);
  });
});
