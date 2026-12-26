import type { TargetResolution } from '@/components/mods/target';
import { mediaAbsolutePath, mediaDocumentPath, type MediaMark, type MediaRef } from '@/lib/media';
import {
  formatMediaFeedback,
  pendingCommentIds,
  type MediaFeedbackItem,
  type MediaThread,
} from '@/lib/media-feedback';
import type { Size } from './viewport';

export type SendableMedia = MediaRef & { src?: string; version?: number };

export interface MadePictures {
  size?: Size;
  pictures: Array<{ blob: Blob; time?: number }>;
}

interface SendDeps {
  resolve: () => TargetResolution;
  flush: () => Promise<void>;
  loadThreads: (documentPath: string) => Promise<MediaThread[]>;
  loadMarks: (documentPath: string) => Promise<MediaMark[]>;
  makePictures: (
    item: SendableMedia,
    marks: MediaMark[],
    threads: MediaThread[],
  ) => Promise<MadePictures>;
  /** Returns the path of the stored picture. */
  upload: (sessionId: string, blob: Blob) => Promise<string>;
  paste: (resolution: TargetResolution, text: string) => Promise<void>;
  markSent: (commentIds: string[]) => Promise<unknown>;
  notify: { success(message: string): void; error(message: string): void };
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function feedbackFor(
  item: SendableMedia,
  sessionId: string,
  deps: SendDeps,
): Promise<MediaFeedbackItem> {
  const documentPath = mediaDocumentPath(item);
  const threads = await deps.loadThreads(documentPath);
  const marks = await deps.loadMarks(documentPath);
  const made = await deps.makePictures(item, marks, threads);
  const pictures: MediaFeedbackItem['pictures'] = [];
  for (const { blob, time } of made.pictures) {
    pictures.push({ path: await deps.upload(sessionId, blob), time });
  }
  return { path: mediaAbsolutePath(item), size: made.size, pictures, threads };
}

/** True when the text is in the terminal. */
export async function sendMedia(items: SendableMedia[], deps: SendDeps): Promise<boolean> {
  const resolution = deps.resolve();
  if (!resolution.target) {
    deps.notify.error(resolution.reason);
    return false;
  }
  const { sessionId, title } = resolution.target;
  const feedback: MediaFeedbackItem[] = [];
  try {
    await deps.flush();
    for (const item of items) feedback.push(await feedbackFor(item, sessionId, deps));
    await deps.paste(resolution, formatMediaFeedback(feedback));
  } catch (error) {
    deps.notify.error(`Send failed: ${reasonOf(error)}`);
    return false;
  }

  try {
    const commentIds = feedback.flatMap((item) => pendingCommentIds(item.threads));
    if (commentIds.length > 0) await deps.markSent(commentIds);
    deps.notify.success(`Pasted into ${title}. Press Enter there to send.`);
  } catch (error) {
    deps.notify.error(
      `The text is in ${title}, but the comments stay marked as new: ${reasonOf(error)}`,
    );
  }
  return true;
}
