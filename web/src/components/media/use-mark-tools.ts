'use client';

import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { MediaMark, MediaPoint } from '@/lib/media';
import { randomId } from '@/lib/random-id';
import { isDoubleTap, keepStroke, swipeStep, type Tap } from './gestures';
import { markSize, pinAt, toFraction, type Pin } from './mark-drawing';
import { PIN_RADIUS_PX } from './mark-layer';
import { localPoint } from './use-viewport';
import {
  distance,
  dragThreshold,
  toScreen,
  toWorld,
  type Point,
  type Size,
  type Viewport,
} from './viewport';

export type Tool = 'pan' | 'pin' | 'pen' | 'arrow' | 'box' | 'text';

const TOUCH_PIN_RADIUS_PX = 22;
const PEN_STEP_PX = 2;
const MAX_PEN_POINTS = 5000;

interface PendingInput {
  kind: 'pin' | 'text';
  point: MediaPoint;
  time?: number;
  text: string;
}

interface MarkToolOptions {
  tool: Tool;
  color: string;
  content: Size | null;
  view: Viewport;
  pins: Pin[];
  video: HTMLVideoElement | null;
  onMark: (mark: MediaMark) => void;
  onSelectPin: (threadId: string) => void;
  onPin: (pin: { point: MediaPoint; time?: number; text: string }) => Promise<boolean>;
  atFit: (view: Viewport) => boolean;
  /** 0 when typed text holds the file: the view still goes back to fit. */
  onSwipe: (step: number) => void;
  onDoubleTap: (point: Point) => void;
}

interface Gesture {
  pointerId: number;
  start: Point;
  startedAt: number;
  last: Point;
  length: number;
  pointerType: string;
  startedAtFit: boolean;
}

function extendMark(mark: MediaMark, point: MediaPoint): MediaMark {
  const last = mark.points[mark.points.length - 1];
  if (last.x === point.x && last.y === point.y) return mark;
  if (mark.kind !== 'pen') return { ...mark, points: [mark.points[0], point] };
  // A full line still has to end where the pointer is.
  const kept = mark.points.slice(0, MAX_PEN_POINTS - 1);
  return { ...mark, points: [...kept, point] };
}

export function useMarkTools(options: MarkToolOptions) {
  const { tool, color, content, view, pins, video } = options;
  const [draft, setDraft] = useState<MediaMark | null>(null);
  const [pending, setPending] = useState<PendingInput | null>(null);
  // Pointer events can arrive before a render, so the handlers read the refs.
  const draftRef = useRef<MediaMark | null>(null);
  const pendingRef = useRef<PendingInput | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const savingPinRef = useRef(false);
  const lastTapRef = useRef<Tap | null>(null);

  const drawing = tool === 'pen' || tool === 'arrow' || tool === 'box';

  const mediaPoint = (screen: Point, size: Size): MediaPoint =>
    toFraction(toWorld(view, screen), size);

  const clamped = ({ x, y }: MediaPoint): MediaPoint => ({
    x: Math.min(1, Math.max(0, x)),
    y: Math.min(1, Math.max(0, y)),
  });

  const putDraft = (mark: MediaMark | null) => {
    draftRef.current = mark;
    setDraft(mark);
  };

  const putPending = (input: PendingInput | null) => {
    pendingRef.current = input;
    setPending(input);
  };

  const hasTypedText = () => !!pendingRef.current?.text.trim();

  /** True, with the focus back in the box, when typed text must not be lost. */
  const keepInput = (): boolean => {
    if (!hasTypedText()) return false;
    inputRef.current?.focus();
    return true;
  };

  const attachInput = useCallback((node: HTMLInputElement | null) => {
    inputRef.current = node;
  }, []);

  const cancel = () => {
    gestureRef.current = null;
    putDraft(null);
  };

  const secondFinger = (time: number) => {
    const gesture = gestureRef.current;
    const mark = draftRef.current;
    if (gesture && mark && keepStroke(time - gesture.startedAt, gesture.length)) {
      options.onMark(mark);
    }
    cancel();
  };

  const onPointerDown = (event: ReactPointerEvent, navigating: boolean) => {
    if (!event.isPrimary) return secondFinger(event.timeStamp);
    if (!content || event.button !== 0 || (tool !== 'pan' && navigating)) return cancel();
    const start = localPoint(event.currentTarget, event);
    gestureRef.current = {
      pointerId: event.pointerId,
      start,
      startedAt: event.timeStamp,
      last: start,
      length: 0,
      pointerType: event.pointerType,
      startedAtFit: options.atFit(view),
    };
    if (tool === 'pan') return;
    // Keeps the focus on the text box that this gesture opens.
    event.preventDefault();
    video?.pause();
    if (!hasTypedText()) putPending(null);
    if (!drawing) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    putDraft({
      id: randomId(),
      kind: tool,
      color,
      size: markSize(tool, content, view.scale),
      points: [clamped(mediaPoint(start, content))],
      time: video?.currentTime,
    });
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    const gesture = gestureRef.current;
    const mark = draftRef.current;
    if (!mark || !content || gesture?.pointerId !== event.pointerId) return;
    const at = localPoint(event.currentTarget, event);
    const moved = distance(gesture.last, at);
    if (moved < PEN_STEP_PX) return;
    gesture.last = at;
    gesture.length += moved;
    putDraft(extendMark(mark, clamped(mediaPoint(at, content))));
  };

  const hitPin = (at: Point, size: Size, touch: boolean): boolean => {
    const scaled = { width: size.width * view.scale, height: size.height * view.scale };
    const origin = toScreen(view, { x: 0, y: 0 });
    const onMedia = { x: at.x - origin.x, y: at.y - origin.y };
    const radius = touch ? TOUCH_PIN_RADIUS_PX : PIN_RADIUS_PX;
    const hit = pinAt(pins, onMedia, scaled, radius);
    if (hit) options.onSelectPin(hit.threadId);
    return !!hit;
  };

  const place = (at: Point, size: Size) => {
    if (tool !== 'pin' && tool !== 'text') return;
    const point = mediaPoint(at, size);
    if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return;
    if (keepInput()) return;
    putPending({ kind: tool, point, time: video?.currentTime, text: '' });
  };

  const panGesture = (gesture: Gesture, end: Tap, moved: boolean) => {
    if (moved) {
      const from = { at: gesture.start, time: gesture.startedAt };
      const touch = gesture.pointerType === 'touch';
      const step = touch && gesture.startedAtFit ? swipeStep(from, end) : 0;
      if (step !== 0) options.onSwipe(keepInput() ? 0 : step);
      return;
    }
    if (isDoubleTap(lastTapRef.current, end)) {
      lastTapRef.current = null;
      options.onDoubleTap(end.at);
    } else {
      lastTapRef.current = end;
    }
  };

  const onPointerUp = (event: ReactPointerEvent) => {
    const gesture = gestureRef.current;
    if (!content || gesture?.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    const mark = draftRef.current;
    putDraft(null);
    const at = localPoint(event.currentTarget, event);
    const moved = distance(gesture.start, at) >= dragThreshold(gesture.pointerType);
    if (!moved && hitPin(at, content, gesture.pointerType === 'touch')) return;
    if (tool === 'pan') return panGesture(gesture, { at, time: event.timeStamp }, moved);
    if (!drawing) {
      if (!moved) place(at, content);
      return;
    }
    if (!mark) return;
    if (moved) options.onMark(extendMark(mark, clamped(mediaPoint(at, content))));
    else if (mark.kind === 'pen') options.onMark(mark);
  };

  const setText = (text: string) => {
    if (pendingRef.current) putPending({ ...pendingRef.current, text });
  };

  const commit = async () => {
    const input = pendingRef.current;
    const text = input?.text.trim();
    if (!input || !content || !text) return putPending(null);
    const { kind, point, time } = input;
    if (kind === 'text') {
      options.onMark({
        id: randomId(),
        kind,
        color,
        size: markSize(kind, content, view.scale),
        points: [point],
        text,
        time,
      });
      putPending(null);
      return;
    }
    if (savingPinRef.current) return;
    savingPinRef.current = true;
    if (await options.onPin({ point, time, text })) putPending(null);
    savingPinRef.current = false;
  };

  return {
    draft,
    pending,
    setText,
    commit,
    keepInput,
    attachInput,
    cancelInput: () => putPending(null),
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: cancel },
  };
}
