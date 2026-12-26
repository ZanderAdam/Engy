'use client';

import { memo, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  RiCheckLine,
  RiChat3Line,
  RiImageLine,
  RiPencilLine,
  RiPlayFill,
  RiVideoLine,
} from '@remixicon/react';
import { mediaKind } from '@/lib/file-types';
import { MEDIA_PREVIEW_EDGE, mediaFileUrl, type MediaRef } from '@/lib/media';
import { cn } from '@/lib/utils';
import { CELL_SIZE, fileNameOf, type GalleryItemBox } from './gallery-layout';
import { useLongPress } from './use-long-press';

const POSTER_TIME = 0.1;

export interface ItemTap {
  touch: boolean;
  toggle: boolean;
  range: boolean;
}

interface GalleryItemProps {
  dir: string;
  item: GalleryItemBox;
  /** The media cookie is set, so a media URL may load. */
  ready: boolean;
  /** Loads the file itself, not the small preview. */
  original: boolean;
  /** An image of this size or smaller, in its own pixels, shows hard pixels like the viewer. */
  pixelatedUpTo: number;
  /** A new value loads the thumbnail again, also after a failure. */
  reload: number;
  /** A video past the budget shows an icon, to keep memory low. */
  loadVideo: boolean;
  multi: boolean;
  selected: boolean;
  openComments: number;
  drawn: boolean;
  onRenew: () => Promise<boolean>;
  onTap: (path: string, tap: ItemTap) => void;
  onLongPress: (path: string) => void;
  onOpen: (path: string) => void;
}

function playOnHover(event: ReactPointerEvent<HTMLVideoElement>) {
  // A browser that refuses to play keeps the first frame.
  if (event.pointerType === 'mouse') event.currentTarget.play().catch(() => {});
}

function stopOnLeave(event: ReactPointerEvent<HTMLVideoElement>) {
  if (event.pointerType !== 'mouse') return;
  event.currentTarget.pause();
  event.currentTarget.currentTime = POSTER_TIME;
}

function Thumbnail({
  media,
  mtime,
  original,
  pixelatedUpTo,
  loadVideo,
  onRenew,
}: {
  media: MediaRef;
  mtime: number;
  original: boolean;
  pixelatedUpTo: number;
  loadVideo: boolean;
  onRenew: () => Promise<boolean>;
}) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState<{ edge: number; original: boolean }>();
  const isVideo = mediaKind(media.path) === 'video';

  const onError = () => {
    if (attempt > 0) {
      setFailed(true);
      return;
    }
    void onRenew().then(() => setAttempt(1));
  };

  if (failed) {
    return (
      <span className="flex flex-col items-center gap-1 text-muted-foreground">
        <RiImageLine className="size-8" />
        Failed to load
      </span>
    );
  }

  if (isVideo && !loadVideo) return <RiVideoLine className="size-10 text-muted-foreground" />;

  if (isVideo) {
    return (
      <>
        <video
          key={attempt}
          src={`${mediaFileUrl(media, { version: mtime })}#t=${POSTER_TIME}`}
          muted
          loop
          playsInline
          preload="metadata"
          className="size-full object-contain"
          onPointerEnter={playOnHover}
          onPointerLeave={stopOnLeave}
          onError={onError}
        />
        <RiPlayFill className="pointer-events-none absolute right-1 bottom-1 size-6 bg-background/80 p-1" />
      </>
    );
  }

  // An image that fills the preview is larger than it, so its own size is not known yet.
  const sizeKnown = !!loaded && (loaded.original || loaded.edge < MEDIA_PREVIEW_EDGE);
  const pixelated = sizeKnown && loaded.edge <= Math.max(pixelatedUpTo, CELL_SIZE / 2);

  return (
    // eslint-disable-next-line @next/next/no-img-element -- the media route sizes its own preview
    <img
      key={attempt}
      src={mediaFileUrl(media, { preview: !original, version: mtime })}
      alt=""
      draggable={false}
      loading="lazy"
      className={cn(
        'pointer-events-none size-full object-contain',
        pixelated && '[image-rendering:pixelated]',
      )}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
        setLoaded({ edge: Math.max(naturalWidth, naturalHeight), original })
      }
      onError={onError}
    />
  );
}

export const GalleryItem = memo(function GalleryItem({
  dir,
  item,
  ready,
  original,
  pixelatedUpTo,
  reload,
  loadVideo,
  multi,
  selected,
  openComments,
  drawn,
  onRenew,
  onTap,
  onLongPress,
  onOpen,
}: GalleryItemProps) {
  const name = fileNameOf(item.path);
  const press = useLongPress(() => onLongPress(item.path));

  return (
    <div
      role="option"
      aria-selected={selected}
      aria-label={name}
      title={item.path}
      className="absolute flex cursor-pointer flex-col"
      style={{ left: item.x, top: item.y, width: item.width, height: item.height }}
      onPointerDown={press.onPointerDown}
      onClick={(event) => {
        event.stopPropagation();
        if (press.consume()) return;
        onTap(item.path, {
          touch: press.isTouch(),
          toggle: event.ctrlKey || event.metaKey,
          range: event.shiftKey,
        });
      }}
      onDoubleClick={() => {
        if (!press.isTouch()) onOpen(item.path);
      }}
      onContextMenu={(event) => {
        if (press.isTouch()) event.preventDefault();
      }}
    >
      <div
        className={cn(
          'relative flex items-center justify-center overflow-hidden border border-border bg-muted/30',
          selected && 'border-primary ring-4 ring-primary',
        )}
        style={{ height: CELL_SIZE }}
      >
        {ready && (
          <Thumbnail
            key={`${item.mtime}:${reload}`}
            media={{ dir, path: item.path }}
            mtime={item.mtime}
            original={original}
            pixelatedUpTo={pixelatedUpTo}
            loadVideo={loadVideo}
            onRenew={onRenew}
          />
        )}
        {multi && (
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute top-2 left-2 flex size-10 items-center justify-center border-2 border-foreground bg-background/80',
              selected && 'border-primary bg-primary text-primary-foreground',
            )}
          >
            {selected && <RiCheckLine className="size-8" />}
          </span>
        )}
        <div className="pointer-events-none absolute top-1 right-1 flex gap-1 text-sm">
          {openComments > 0 && (
            <span
              className="flex items-center gap-1 bg-orange-500 px-1.5 py-0.5 font-bold text-black"
              aria-label={`${openComments} open comments`}
            >
              <RiChat3Line className="size-4" />
              {openComments}
            </span>
          )}
          {drawn && (
            <span className="bg-background/80 p-1" aria-label="Has drawings">
              <RiPencilLine className="size-4" />
            </span>
          )}
        </div>
      </div>
      <span className="truncate pt-1 text-center text-sm text-muted-foreground">{name}</span>
    </div>
  );
});
