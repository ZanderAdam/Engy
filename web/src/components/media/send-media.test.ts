import { describe, expect, it, vi } from 'vitest';
import type { MediaThread } from '@/lib/media-feedback';
import { sendMedia } from './send-media';

const comment = (id: string, sentAt: string | null = null) => ({
  id,
  text: id,
  userId: 'local-user',
  sentAt,
  createdAt: '2026-01-01',
});

const threads: MediaThread[] = [
  {
    id: 'open',
    documentPath: 'media:///repo/a.png',
    resolved: false,
    comments: [comment('old', '2026-01-02'), comment('new')],
  },
  {
    id: 'done',
    documentPath: 'media:///repo/a.png',
    resolved: true,
    comments: [comment('closed')],
  },
];

function deps() {
  return {
    resolve: vi.fn(() => ({ target: { sessionId: 's', title: 'Claude' } }) as const),
    flush: vi.fn(async () => {}),
    loadThreads: vi.fn(async () => threads),
    loadMarks: vi.fn(async () => []),
    makePictures: vi.fn(async () => ({ pictures: [{ blob: new Blob(['x']) }] })),
    upload: vi.fn(async () => '/tmp/p.png'),
    paste: vi.fn(async () => {}),
    markSent: vi.fn(async () => {}),
    notify: { success: vi.fn(), error: vi.fn() },
  };
}

const items = [{ dir: '/repo', path: 'a.png' }];

describe('sendMedia', () => {
  it('[FR-MEDIA-340] should mark exactly the pending comments after a good paste', async () => {
    const d = deps();

    await expect(sendMedia(items, d)).resolves.toBe(true);

    expect(d.paste).toHaveBeenCalledOnce();
    expect(d.markSent).toHaveBeenCalledWith(['new']);
    expect(d.notify.success).toHaveBeenCalledWith(expect.stringContaining('Claude'));
  });

  it('[FR-MEDIA-340] should upload, paste and mark nothing without a terminal', async () => {
    const d = { ...deps(), resolve: () => ({ target: null, reason: 'No agent terminal.' }) };

    await expect(sendMedia(items, d)).resolves.toBe(false);

    expect(d.notify.error).toHaveBeenCalledWith('No agent terminal.');
    for (const call of [d.flush, d.upload, d.paste, d.markSent])
      expect(call).not.toHaveBeenCalled();
  });

  it('[FR-MEDIA-340] should mark nothing when the paste fails', async () => {
    const d = deps();
    d.paste.mockRejectedValue(new Error('closed'));

    await expect(sendMedia(items, d)).resolves.toBe(false);

    expect(d.markSent).not.toHaveBeenCalled();
    expect(d.notify.error).toHaveBeenCalledWith('Send failed: closed');
  });

  it('[FR-MEDIA-340] should stop before the upload when a drawing cannot be saved', async () => {
    const d = deps();
    d.flush.mockRejectedValue(new Error('not saved'));

    await expect(sendMedia(items, d)).resolves.toBe(false);

    for (const call of [d.upload, d.paste, d.markSent]) expect(call).not.toHaveBeenCalled();
  });

  it('[FR-MEDIA-340] should say the text is in the terminal when marking fails', async () => {
    const d = deps();
    d.markSent.mockRejectedValue(new Error('offline'));

    await expect(sendMedia(items, d)).resolves.toBe(true);

    expect(d.notify.error).toHaveBeenCalledWith(
      'The text is in Claude, but the comments stay marked as new: offline',
    );
  });
});
