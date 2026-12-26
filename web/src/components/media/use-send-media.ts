'use client';

import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { pasteIntoTerminal, sendToTarget } from '@/components/mods/target';
import { readFileAsBase64 } from '@/components/terminal/use-terminal-image-upload';
import { mediaKind } from '@/lib/file-types';
import { mediaFileUrl, type MediaMark } from '@/lib/media';
import { numberThreads, toMediaThreads, type MediaThread } from '@/lib/media-feedback';
import { trpc } from '@/lib/trpc';
import { pinsFor } from './mark-drawing';
import {
  closeVideo,
  groupByTime,
  loadImage,
  openVideo,
  renderPicture,
  seekVideo,
} from './render-picture';
import { flushMediaMarks } from './use-media-marks';
import { ensureMediaSession, renewMediaSession } from './use-media-session';
import { sendMedia, type MadePictures, type SendableMedia } from './send-media';
import { useMediaTarget } from './use-media-target';

type Picture = MadePictures['pictures'][number];

async function withMediaUrl<T>(item: SendableMedia, load: (url: string) => Promise<T>): Promise<T> {
  if (item.src) return load(item.src);
  const url = mediaFileUrl(item, { version: item.version });
  await ensureMediaSession();
  try {
    return await load(url);
  } catch {
    await renewMediaSession();
    return load(url);
  }
}

async function videoPictures(
  url: string,
  marks: MediaMark[],
  threads: MediaThread[],
): Promise<MadePictures> {
  const numbers = numberThreads(threads);
  const pins = pinsFor(threads, numbers).map((pin) => ({
    ...pin,
    time: threads.find((thread) => thread.id === pin.threadId)?.time,
  }));
  const groups = groupByTime(marks, pins);
  const video = await openVideo(url);
  try {
    const size = { width: video.videoWidth, height: video.videoHeight };
    const pictures: Picture[] = [];
    for (const group of groups) {
      await seekVideo(video, group.time);
      const { marks: at, pins: pinned } = group;
      const blob = await renderPicture({ source: video, size, marks: at, pins: pinned });
      pictures.push({ blob, time: group.label });
    }
    return { size, pictures };
  } finally {
    closeVideo(video);
  }
}

async function makePictures(
  item: SendableMedia,
  marks: MediaMark[],
  threads: MediaThread[],
): Promise<MadePictures> {
  const pins = pinsFor(threads, numberThreads(threads));
  if (marks.length === 0 && pins.length === 0) return { pictures: [] };

  return withMediaUrl(item, async (url) => {
    if (mediaKind(item.path) === 'video') return videoPictures(url, marks, threads);
    const { source, size } = await loadImage(url);
    return { size, pictures: [{ blob: await renderPicture({ source, size, marks, pins }) }] };
  });
}

export function useSendMedia() {
  const terminal = useMediaTarget();
  const utils = trpc.useUtils();
  const [sending, setSending] = useState(false);
  const { resolve, focusTerminal } = terminal;

  const send = useCallback(
    async (items: SendableMedia[]): Promise<boolean> => {
      setSending(true);
      try {
        return await sendMedia(items, {
          resolve,
          flush: flushMediaMarks,
          loadThreads: async (documentPath) =>
            toMediaThreads(await utils.client.comment.listThreads.query({ documentPath })),
          loadMarks: async (documentPath) => {
            const [stored] = await utils.client.media.marks.query({ documentPath });
            return stored?.marks ?? [];
          },
          makePictures,
          upload: async (sessionId, blob) => {
            const { path } = await utils.client.terminal.uploadImage.mutate({
              sessionId,
              mimeType: 'image/png',
              base64: await readFileAsBase64(blob),
            });
            return path;
          },
          paste: (resolution, text) =>
            sendToTarget({
              text,
              submit: false,
              directSubmit: false,
              resolve: () => resolution,
              reveal: focusTerminal,
              submitText: () => Promise.reject(new Error('Media feedback never submits')),
              pasteText: (id, body) => pasteIntoTerminal(id, body, focusTerminal),
            }),
          markSent: async (commentIds) => {
            await utils.client.comment.markSent.mutate({ commentIds });
            void utils.comment.listThreads.invalidate();
            void utils.comment.listThreadsByPrefix.invalidate();
          },
          notify: toast,
        });
      } finally {
        setSending(false);
      }
    },
    [resolve, focusTerminal, utils],
  );

  return { send, sending, target: terminal.target };
}
