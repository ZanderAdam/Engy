'use client';

import {
  useRef,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/utils';
import { GROUP_HEADER_HEIGHT, type GalleryLayout } from './gallery-layout';
import { useFlick } from './use-flick';
import type { useViewport } from './use-viewport';
import { dragThreshold } from './viewport';

const HEADER_FONT_PX = 13;

interface GalleryCanvasProps {
  viewport: ReturnType<typeof useViewport>;
  containerRef: (node: HTMLElement | null) => void;
  layout: GalleryLayout;
  rootName: string;
  onClearSelection: () => void;
  /** A quick drag keeps the canvas moving. */
  flick: boolean;
  children: ReactNode;
}

export function GalleryCanvas({
  viewport,
  containerRef,
  layout,
  rootName,
  onClearSelection,
  flick,
  children,
}: GalleryCanvasProps) {
  const pressRef = useRef({ x: 0, y: 0, pointerType: 'mouse' });
  const momentum = useFlick(viewport.setView);
  const { view, panHandlers } = viewport;

  const onPointerDown = (event: ReactPointerEvent) => {
    const { clientX: x, clientY: y, pointerType } = event;
    pressRef.current = { x, y, pointerType };
    panHandlers.onPointerDown(event);
    momentum.onPointerDown(event);
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    panHandlers.onPointerMove(event);
    momentum.onPointerMove(event);
  };

  const onPointerUp = (event: ReactPointerEvent) => {
    panHandlers.onPointerUp(event);
    if (flick) momentum.onPointerUp(event);
  };

  // A drag ends with a click too, and it must not change the selection.
  const onClickCapture = (event: MouseEvent) => {
    const moved = Math.hypot(
      event.clientX - pressRef.current.x,
      event.clientY - pressRef.current.y,
    );
    if (moved >= dragThreshold(pressRef.current.pointerType)) event.stopPropagation();
  };

  return (
    <div
      ref={containerRef}
      role="listbox"
      aria-label="Media"
      aria-multiselectable
      className={cn(
        'relative size-full touch-none overflow-hidden overscroll-none select-none [-webkit-touch-callout:none]',
        viewport.isPanning && 'cursor-grabbing',
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={panHandlers.onPointerCancel}
      onClickCapture={onClickCapture}
      onClick={onClearSelection}
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{
          width: layout.width,
          height: layout.height,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
        }}
      >
        {layout.groups.map((group) => (
          <div
            key={group.folder}
            className="absolute left-0 flex items-end pb-1 font-medium whitespace-nowrap text-muted-foreground"
            style={{
              top: group.y,
              height: GROUP_HEADER_HEIGHT,
              fontSize: Math.min(GROUP_HEADER_HEIGHT * 0.7, HEADER_FONT_PX / view.scale),
            }}
          >
            {group.folder || rootName} ({group.count})
          </div>
        ))}
        {children}
      </div>
    </div>
  );
}
