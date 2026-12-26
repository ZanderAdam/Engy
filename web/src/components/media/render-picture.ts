import type { MediaMark } from '@/lib/media';
import { TERMINAL_IMAGE_MAX_BYTES } from '@/lib/terminal-image';
import { drawMarks, drawPins, type Pin } from './mark-drawing';
import { imageSize } from './natural-size';
import type { Size } from './viewport';

const MAX_SIDE = 2000;
const MIN_SIDE = 640;
const SHRINK = 0.75;
const MIN_PIN_RADIUS = 11;
const VIDEO_TIMEOUT_MS = 15_000;

interface PicturePlan extends Size {
  /** False for an upscale of a small image, which keeps its hard pixels. */
  smooth: boolean;
}

export function planPicture({ width, height }: Size): PicturePlan {
  const longest = Math.max(width, height);
  let scale = 1;
  if (longest > MAX_SIDE) scale = MAX_SIDE / longest;
  else if (longest < MIN_SIDE) scale = Math.ceil(MIN_SIDE / longest);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    smooth: scale <= 1,
  };
}

export function shrinkPlan({ width, height }: PicturePlan): PicturePlan {
  return {
    width: Math.max(1, Math.floor(width * SHRINK)),
    height: Math.max(1, Math.floor(height * SHRINK)),
    smooth: true,
  };
}

interface TimeGroup {
  /** The first real time of the group, so the frame is the one the user marked. */
  time: number;
  label: number;
  marks: MediaMark[];
  pins: Pin[];
}

function tenth(time: number): number {
  return Math.round(time * 10) / 10;
}

/** One group, so one picture, for each tenth of a second that has a mark or a pin. */
export function groupByTime(marks: MediaMark[], pins: Array<Pin & { time?: number }>): TimeGroup[] {
  const groups = new Map<number, TimeGroup>();
  const groupAt = (time = 0) => {
    const label = tenth(time);
    let group = groups.get(label);
    if (!group) {
      group = { time, label, marks: [], pins: [] };
      groups.set(label, group);
    }
    return group;
  };
  for (const mark of marks) groupAt(mark.time).marks.push(mark);
  for (const pin of pins) groupAt(pin.time).pins.push(pin);
  return [...groups.values()].sort((a, b) => a.label - b.label);
}

function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('The browser could not make the picture'));
    }, 'image/png');
  });
}

export async function renderPicture({
  source,
  size,
  marks,
  pins,
  encode = toPng,
}: {
  source: CanvasImageSource;
  size: Size;
  marks: MediaMark[];
  pins: Pin[];
  encode?: (canvas: HTMLCanvasElement) => Promise<Blob>;
}): Promise<Blob> {
  const canvas = document.createElement('canvas');
  let plan = planPicture(size);
  try {
    for (;;) {
      canvas.width = plan.width;
      canvas.height = plan.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('The browser could not make the picture');
      ctx.imageSmoothingEnabled = plan.smooth;
      ctx.drawImage(source, 0, 0, plan.width, plan.height);
      drawMarks(ctx, marks, plan);
      const radius = Math.max(MIN_PIN_RADIUS, Math.max(plan.width, plan.height) * 0.014);
      drawPins(ctx, pins, plan, radius);
      const blob = await encode(canvas);
      if (blob.size <= TERMINAL_IMAGE_MAX_BYTES || Math.max(plan.width, plan.height) <= 1) {
        return blob;
      }
      plan = shrinkPlan(plan);
    }
  } finally {
    // iOS counts a dropped canvas against its memory limit until the size is zero.
    canvas.width = 0;
  }
}

export async function loadImage(url: string): Promise<{ source: HTMLImageElement; size: Size }> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return { source: image, size: imageSize(image) };
}

function once(video: HTMLVideoElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error?: Error) => {
      clearTimeout(timer);
      video.removeEventListener(event, onEvent);
      video.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onEvent = () => done();
    const onError = () => done(new Error('The video did not load'));
    const timer = setTimeout(
      () => done(new Error('The video did not load in time')),
      VIDEO_TIMEOUT_MS,
    );
    video.addEventListener(event, onEvent);
    video.addEventListener('error', onError);
  });
}

/**
 * iOS decodes no frame for a video that is not in the page or has not played. A muted
 * inline play needs no user gesture, so it works after the awaits of a send.
 */
export async function openVideo(url: string): Promise<HTMLVideoElement> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.preload = 'auto';
  video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.append(video);
  try {
    const loaded = once(video, 'loadedmetadata');
    video.src = url;
    video.load();
    await loaded;
    // Refused in low power mode. The seek below then has to give the frame.
    await video.play().catch(() => undefined);
    video.pause();
    return video;
  } catch (error) {
    closeVideo(video);
    throw error;
  }
}

export function closeVideo(video: HTMLVideoElement) {
  video.removeAttribute('src');
  video.load();
  video.remove();
}

/** A video frame is opaque, so a clear pixel grid means that nothing was decoded. */
export function isBlankFrame(rgba: Uint8ClampedArray): boolean {
  for (let alpha = 3; alpha < rgba.length; alpha += 4) {
    if (rgba[alpha] !== 0) return false;
  }
  return true;
}

function assertFrame(video: HTMLVideoElement) {
  const canvas = document.createElement('canvas');
  canvas.width = 8;
  canvas.height = 8;
  const ctx = canvas.getContext('2d');
  ctx?.drawImage(video, 0, 0, 8, 8);
  if (!ctx || isBlankFrame(ctx.getImageData(0, 0, 8, 8).data)) {
    throw new Error('The browser gave no video frame. Play the video once, then send again.');
  }
}

export async function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  const target = Math.min(time, video.duration || time);
  if (Math.abs(video.currentTime - target) >= 0.001) {
    const seeked = once(video, 'seeked');
    video.currentTime = target;
    await seeked;
  }
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) await once(video, 'loadeddata');
  assertFrame(video);
}
