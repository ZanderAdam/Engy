'use client';

import { useEffect, useRef, useState } from 'react';
import type { MediaMark } from '@/lib/media';
import { drawMarks, drawPins, type Pin } from './mark-drawing';
import type { Size, Viewport } from './viewport';

export const PIN_RADIUS_PX = 11;

interface MarkLayerProps {
  content: Size;
  view: Viewport;
  marks: MediaMark[];
  pins: Pin[];
  activeThreadId?: string;
}

export function MarkLayer({ content, view, marks, pins, activeThreadId }: MarkLayerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() =>
      setBox({ width: canvas.clientWidth, height: canvas.clientHeight }),
    );
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    // iOS limits canvas memory, so a 3x screen draws at 2x.
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(box.width * ratio);
    const height = Math.round(box.height * ratio);
    // A new size allocates the canvas again, which is slow on each frame of a pan.
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, box.width, box.height);
    ctx.translate(view.x, view.y);
    const drawn = { width: content.width * view.scale, height: content.height * view.scale };
    drawMarks(ctx, marks, drawn);
    drawPins(ctx, pins, drawn, PIN_RADIUS_PX, activeThreadId);
  }, [box, content, view, marks, pins, activeThreadId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    // iOS frees canvas memory late unless the size drops to zero.
    return () => {
      if (canvas) canvas.width = 0;
    };
  }, []);

  return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 size-full" />;
}
