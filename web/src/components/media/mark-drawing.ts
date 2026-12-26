import type { MediaMark, MediaPoint } from '@/lib/media';
import type { MediaThread } from '@/lib/media-feedback';
import type { Point, Size } from './viewport';

export const MARK_COLORS = ['#ef4444', '#facc15', '#22c55e', '#3b82f6', '#ffffff'];
/** Sizes in screen pixels at the zoom of the moment, so a finger mark reads on a small screen. */
const LINE_SCREEN_PX = 4;
const TEXT_SCREEN_PX = 18;
const LINE_LIMITS = [0.002, 0.03];
const TEXT_LIMITS = [0.02, 0.12];

const TIME_WINDOW_S = 0.15;
const OUTLINE = 'rgba(0, 0, 0, 0.7)';
const PIN_COLOR = '#f97316';

export interface Pin {
  threadId: string;
  number: number;
  point: MediaPoint;
}

/** An image has no current time and shows everything. */
export function isShownAt(time: number | undefined, currentTime: number | undefined): boolean {
  if (currentTime === undefined) return true;
  return Math.abs((time ?? 0) - currentTime) <= TIME_WINDOW_S;
}

export function pinsFor(
  threads: MediaThread[],
  numbers: Map<string, number>,
  currentTime?: number,
): Pin[] {
  return threads.flatMap((thread) => {
    const number = numbers.get(thread.id);
    if (number === undefined || !thread.point || !isShownAt(thread.time, currentTime)) return [];
    return [{ threadId: thread.id, number, point: thread.point }];
  });
}

export function toPixels(point: MediaPoint, size: Size): Point {
  return { x: point.x * size.width, y: point.y * size.height };
}

export function toFraction(point: Point, size: Size): MediaPoint {
  return { x: point.x / size.width, y: point.y / size.height };
}

export function markPixels(size: number, media: Size): number {
  return size * Math.max(media.width, media.height);
}

export function markSize(kind: MediaMark['kind'], media: Size, scale: number): number {
  const [min, max] = kind === 'text' ? TEXT_LIMITS : LINE_LIMITS;
  const screen = kind === 'text' ? TEXT_SCREEN_PX : LINE_SCREEN_PX;
  const size = screen / (Math.max(media.width, media.height) * scale);
  return Math.min(max, Math.max(min, size));
}

export function arrowHead(from: Point, tip: Point, length: number): [Point, Point] {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const wing = (turn: number) => ({
    x: tip.x - length * Math.cos(angle + turn),
    y: tip.y - length * Math.sin(angle + turn),
  });
  return [wing(Math.PI / 6), wing(-Math.PI / 6)];
}

export function boxRect(a: Point, b: Point): Point & Size {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/** The nearest pin within `radius`, so large touch targets that overlap still pick well. */
export function pinAt(pins: Pin[], point: Point, media: Size, radius: number): Pin | undefined {
  const away = (pin: Pin) => {
    const centre = toPixels(pin.point, media);
    return Math.hypot(centre.x - point.x, centre.y - point.y);
  };
  return pins.filter((pin) => away(pin) <= radius).sort((a, b) => away(a) - away(b))[0];
}

function traceMark(ctx: CanvasRenderingContext2D, mark: MediaMark, size: Size, width: number) {
  const points = mark.points.map((point) => toPixels(point, size));
  const first = points[0];
  const last = points[points.length - 1];
  ctx.beginPath();
  if (mark.kind === 'box') {
    const box = boxRect(first, last);
    ctx.rect(box.x, box.y, box.width, box.height);
    return;
  }
  ctx.moveTo(first.x, first.y);
  if (mark.kind === 'pen') {
    // A single point still has to draw a dot.
    for (const point of points) ctx.lineTo(point.x, point.y);
    return;
  }
  ctx.lineTo(last.x, last.y);
  const [left, right] = arrowHead(first, last, width * 5);
  ctx.moveTo(left.x, left.y);
  ctx.lineTo(last.x, last.y);
  ctx.lineTo(right.x, right.y);
}

function drawText(ctx: CanvasRenderingContext2D, mark: MediaMark, size: Size) {
  const height = Math.max(8, markPixels(mark.size, size));
  const { x, y } = toPixels(mark.points[0], size);
  ctx.font = `bold ${height}px sans-serif`;
  ctx.textBaseline = 'top';
  ctx.lineWidth = Math.max(2, height / 8);
  ctx.strokeStyle = OUTLINE;
  ctx.strokeText(mark.text ?? '', x, y);
  ctx.fillStyle = mark.color;
  ctx.fillText(mark.text ?? '', x, y);
}

/** `size` is the drawn size of the media, so the overlay and the PNG share this code. */
export function drawMarks(ctx: CanvasRenderingContext2D, marks: MediaMark[], size: Size) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const mark of marks) {
    if (mark.kind === 'text') {
      drawText(ctx, mark, size);
      continue;
    }
    const width = Math.max(1.5, markPixels(mark.size, size));
    traceMark(ctx, mark, size, width);
    ctx.lineWidth = width + Math.max(2, width * 0.6);
    ctx.strokeStyle = OUTLINE;
    ctx.stroke();
    ctx.lineWidth = width;
    ctx.strokeStyle = mark.color;
    ctx.stroke();
  }
}

export function drawPins(
  ctx: CanvasRenderingContext2D,
  pins: Pin[],
  size: Size,
  radius: number,
  activeThreadId?: string,
) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `bold ${radius * 1.2}px sans-serif`;
  for (const pin of pins) {
    const { x, y } = toPixels(pin.point, size);
    const active = pin.threadId === activeThreadId;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = PIN_COLOR;
    ctx.fill();
    ctx.lineWidth = active ? radius * 0.35 : radius * 0.18;
    ctx.strokeStyle = active ? '#ffffff' : OUTLINE;
    ctx.stroke();
    ctx.fillStyle = '#000000';
    ctx.fillText(String(pin.number), x, y);
  }
  ctx.textAlign = 'start';
}
