import { describe, expect, it } from 'vitest';
import {
  formatMediaFeedback,
  numberThreads,
  pendingCommentIds,
  toMediaThreads,
  type MediaThread,
} from './media-feedback';

function thread(id: string, createdAt: string, extra: Partial<MediaThread> = {}): MediaThread {
  return {
    id,
    documentPath: 'media:///repo/a.png',
    resolved: false,
    point: { x: 0.5, y: 0.25 },
    comments: [
      { id: `${id}-1`, text: `text ${id}`, userId: 'local-user', sentAt: null, createdAt },
    ],
    ...extra,
  };
}

describe('numberThreads', () => {
  it('[FR-MEDIA-310] should number open pins in creation order, for each file', () => {
    const numbers = numberThreads([
      thread('late', '2026-01-02'),
      thread('file', '2026-01-01', { point: undefined }),
      thread('done', '2026-01-01', { resolved: true }),
      thread('early', '2026-01-01'),
      thread('other', '2026-01-03', { documentPath: 'media:///repo/b.png' }),
    ]);
    expect([...numbers]).toEqual([
      ['early', 1],
      ['late', 2],
      ['other', 1],
    ]);
  });
});

describe('toMediaThreads', () => {
  it('[FR-MEDIA-110] should read the place and time and drop deleted comments', () => {
    const [result] = toMediaThreads([
      {
        id: 't',
        documentPath: 'media:///repo/a.mp4',
        resolved: null,
        metadata: { type: 'media', point: { x: 0.1, y: 0.2 }, time: 4 },
        comments: [
          { id: '1', body: 'keep', userId: null, sentAt: null, createdAt: null },
          { id: '2', body: null, userId: null, sentAt: null, createdAt: null, deletedAt: 'x' },
        ],
      },
    ]);
    expect(result).toMatchObject({ point: { x: 0.1, y: 0.2 }, time: 4, resolved: false });
    expect(result.comments.map((c) => c.text)).toEqual(['keep']);
  });
});

describe('formatMediaFeedback', () => {
  const size = { width: 640, height: 840 };

  it('[FR-MEDIA-300] should give the path, the pictures and the comments by pin number', () => {
    const text = formatMediaFeedback([
      {
        path: '/repo/a.png',
        size,
        pictures: [{ path: '/tmp/p.png' }],
        threads: [thread('two', '2026-01-02'), thread('one', '2026-01-01')],
      },
    ]);
    expect(text.startsWith('# Feedback on 1 file\n')).toBe(true);
    expect(text).toContain('replyToComment');
    expect(text).toContain(
      [
        '/repo/a.png',
        'Marked picture: /tmp/p.png',
        '`thread: one`',
        'Pin 1 (at 320,210 px): text one',
        '`thread: two`',
        'Pin 2 (at 320,210 px): text two',
      ].join('\n'),
    );
  });

  it('[FR-MEDIA-330] should name the time of each video picture and pin', () => {
    const text = formatMediaFeedback([
      {
        path: '/repo/a.mp4',
        size,
        pictures: [{ path: '/tmp/1.png', time: 3.2 }],
        threads: [thread('t', '2026-01-01', { time: 4.12 })],
      },
    ]);
    expect(text).toContain('Marked picture: /tmp/1.png at 3.2s');
    expect(text).toContain('Pin 1 at 4.1s (at 320,210 px): text t');
  });

  it('[FR-MEDIA-310] should keep the number of an open pin that was already sent', () => {
    const sent = thread('old', '2026-01-01');
    sent.comments[0].sentAt = '2026-01-05';
    const items = [
      {
        path: '/repo/a.png',
        pictures: [],
        threads: [sent, thread('new', '2026-01-02', { point: { x: 0, y: 0 } })],
      },
    ];
    const text = formatMediaFeedback(items);
    expect(text).not.toContain('text old');
    expect(text).toContain('Pin 2: text new');
    expect(pendingCommentIds(items[0].threads)).toEqual(['new-1']);
  });

  it('[FR-MEDIA-300] should show the earlier comments of a thread with a new reply', () => {
    const replied = thread('r', '2026-01-01', { point: undefined });
    replied.comments[0].sentAt = '2026-01-02';
    replied.comments.push({
      id: 'r-2',
      text: 'again',
      userId: 'local-user',
      sentAt: null,
      createdAt: '2026-01-03',
    });
    const text = formatMediaFeedback([{ path: '/repo/a.png', pictures: [], threads: [replied] }]);
    expect(text).toContain('Comment:\nEarlier in this thread (already sent):');
    expect(text).toContain('> **user:** again');
  });

  it('[FR-MEDIA-300] should give only the path of a file with nothing on it', () => {
    const text = formatMediaFeedback([
      { path: '/repo/a.png', pictures: [], threads: [] },
      { path: '/repo/b.png', pictures: [], threads: [] },
    ]);
    expect(text).toBe('# Feedback on 2 files\n\n/repo/a.png\n\n/repo/b.png');
  });
});
