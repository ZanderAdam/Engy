'use client';

import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { MediaKind } from '@/lib/file-types';
import type { MediaMark } from '@/lib/media';
import { cn } from '@/lib/utils';
import type { Pin } from './mark-drawing';
import { MarkLayer } from './mark-layer';
import { MediaElement } from './media-element';
import { PIXELATED_FROM_SCALE, type Size, type Viewport } from './viewport';

const STAGE_STYLE = {
  WebkitTouchCallout: 'none',
  WebkitUserSelect: 'none',
  backgroundImage: 'repeating-conic-gradient(var(--muted) 0 25%, transparent 0 50%)',
  backgroundSize: '16px 16px',
} as const;

interface MediaStageProps {
  containerRef: (node: HTMLElement | null) => void;
  handlers: Record<
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel',
    (event: ReactPointerEvent) => void
  >;
  cursor: string;
  /** Absent until the media session is open. */
  url?: string;
  kind: MediaKind;
  name: string;
  content: Size | null;
  view: Viewport;
  marks: MediaMark[];
  pins: Pin[];
  activeThreadId?: string;
  onSize: (size: Size) => void;
  onVideo: (video: HTMLVideoElement | null) => void;
  onRenew?: () => Promise<boolean>;
  children?: ReactNode;
}

export function MediaStage({
  containerRef,
  handlers,
  cursor,
  url,
  kind,
  name,
  content,
  view,
  marks,
  pins,
  activeThreadId,
  onSize,
  onVideo,
  onRenew,
  children,
}: MediaStageProps) {
  return (
    <div
      ref={containerRef}
      className={cn(
        'relative min-h-0 flex-1 touch-none overflow-hidden overscroll-none select-none',
        cursor,
      )}
      style={STAGE_STYLE}
      {...handlers}
    >
      {url ? (
        <MediaElement
          url={url}
          kind={kind}
          name={name}
          style={{
            width: content?.width,
            height: content?.height,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            imageRendering: view.scale >= PIXELATED_FROM_SCALE ? 'pixelated' : 'auto',
            visibility: content ? 'visible' : 'hidden',
          }}
          onSize={onSize}
          onVideo={onVideo}
          onRenew={onRenew}
        />
      ) : (
        <p className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
          Loading...
        </p>
      )}
      {content && (
        <MarkLayer
          content={content}
          view={view}
          marks={marks}
          pins={pins}
          activeThreadId={activeThreadId}
        />
      )}
      {children}
    </div>
  );
}
