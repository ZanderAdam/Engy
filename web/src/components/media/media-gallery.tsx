'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { mediaKind } from '@/lib/file-types';
import { mediaDocumentPath } from '@/lib/media';
import { GalleryCanvas } from './gallery-canvas';
import { GalleryItem, type ItemTap } from './gallery-item';
import {
  CELL_SIZE,
  fileNameOf,
  itemsWithOriginal,
  layoutGallery,
  nearestToCenter,
  viewShowing,
  visibleItems,
} from './gallery-layout';
import { PIXELATED_FROM_SCALE, type Size } from './viewport';
import { GalleryPanel } from './gallery-panel';
import {
  clickSelection,
  EMPTY_SELECTION,
  isOpenTap,
  moveSelection,
  selectAll,
  selectedInOrder,
  toggleSelected,
  type Direction,
} from './gallery-selection';
import { GalleryToolbar } from './gallery-toolbar';
import { useElementSize, useIsCompact } from './use-element-size';
import { useGalleryFeedback, useMediaList } from './use-gallery-data';
import { useGalleryKeys } from './use-gallery-keys';
import { useIsTouch } from './use-gallery-touch';
import { useMediaSession } from './use-media-session';
import { PHONE_COLUMNS, usePhoneCanvas } from './use-phone-canvas';
import { useViewport } from './use-viewport';

const MARGIN_PX = 200;
const PANEL_WIDTH_PX = 288;
const PHONE_BAR_PX = 100;
const MAX_SCALE = 8;
const TOUCH_VIDEO_LIMIT = 4;
const TOUCH_ORIGINAL_LIMIT = 4;
const ORIGINAL_LIMIT = 24;
/** A step, so that a zoom does not render each item at each frame. */
const PIXEL_STEP = 32;

/** The part of the canvas that the selection panel does not cover. */
function uncovered(size: Size, compact: boolean): Size {
  if (compact) return { width: size.width, height: size.height - PHONE_BAR_PX };
  return { width: size.width - PANEL_WIDTH_PX, height: size.height };
}

function Notice({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center">
      <p className="text-sm font-medium">{title}</p>
      {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
      {children}
    </div>
  );
}

interface MediaGalleryProps {
  dir: string;
  /** Takes the keys. False while the viewer covers the gallery. */
  active: boolean;
  /** False in a hidden tab and under the viewer: then it holds no large files. */
  visible: boolean;
  onOpen: (path: string) => void;
}

export function MediaGallery({ dir, active, visible: visibleOnScreen, onOpen }: MediaGalleryProps) {
  const list = useMediaList(dir);
  const session = useMediaSession();
  const [filter, setFilter] = useState('');
  const [selection, setSelection] = useState(EMPTY_SELECTION);
  const [multi, setMulti] = useState(false);
  const [size, sizeRef] = useElementSize();
  const compact = useIsCompact(size);
  const touch = useIsTouch();
  // A phone in landscape is wide, but has the memory of a phone.
  const lowMemory = compact || touch;
  const [reload, setReload] = useState(0);

  const files = useMemo(() => list.data?.files ?? [], [list.data]);
  const mtimes = useMemo(() => new Map(files.map((file) => [file.path, file.mtime])), [files]);
  const feedback = useGalleryFeedback(dir);

  const layout = useMemo(() => {
    const wanted = filter.trim().toLowerCase();
    const shown = files.filter((file) => fileNameOf(file.path).toLowerCase().includes(wanted));
    const columns = compact ? PHONE_COLUMNS : undefined;
    return layoutGallery(size ? shown : [], size ?? { width: 0, height: 0 }, columns);
  }, [files, filter, size, compact]);
  const order = useMemo(() => layout.items.map((item) => item.path), [layout]);
  const selected = selectedInOrder(selection, order);

  const viewport = useViewport({ content: compact ? null : layout, maxScale: MAX_SCALE });
  const { containerRef } = viewport;
  const canvasRef = useCallback(
    (node: HTMLElement | null) => {
      containerRef(node);
      sizeRef(node);
    },
    [containerRef, sizeRef],
  );
  const phone = usePhoneCanvas({
    enabled: compact,
    layout,
    size,
    view: viewport.view,
    bottomSpace: selected.length > 0 ? PHONE_BAR_PX : 0,
    setView: viewport.setView,
  });

  // The item handlers stay stable, so that a pan does not render each item again.
  const latest = useRef({ selection, order, multi, onOpen });
  useEffect(() => {
    latest.current = { selection, order, multi, onOpen };
  });
  const tap = useCallback((path: string, { touch, toggle, range }: ItemTap) => {
    const current = latest.current;
    if (isOpenTap(current.selection, path, { touch, multi: current.multi })) {
      current.onOpen(path);
      return;
    }
    const modifiers = { toggle: toggle || current.multi, range };
    setSelection((prev) => clickSelection(prev, current.order, path, modifiers));
  }, []);
  const longPress = useCallback((path: string) => {
    setMulti(true);
    setSelection((prev) => (prev.selected.has(path) ? prev : toggleSelected(prev, path)));
  }, []);
  const open = useCallback((path: string) => latest.current.onOpen(path), []);
  const clear = () => {
    setSelection(EMPTY_SELECTION);
    setMulti(false);
  };

  const show = (path: string | null, free: Size) => {
    const item = layout.items.find((entry) => entry.path === path);
    if (item) viewport.setView((view) => viewShowing(item, view, free));
  };

  const move = (direction: Direction) => {
    const next = moveSelection(selection, layout.items, direction);
    setSelection(next);
    if (size) show(next.focus, uncovered(size, compact));
  };

  useGalleryKeys(
    {
      onSelectAll: () => setSelection(selectAll(order)),
      onClear: clear,
      onMove: move,
      onOpen: () => {
        const path = selection.focus ?? selected[0];
        if (path && selected.includes(path)) onOpen(path);
      },
    },
    active,
  );

  // One new cookie for all the thumbnails that fail together.
  const renewal = useRef<Promise<boolean> | null>(null);
  const { renew } = session;
  const renewOnce = useCallback(() => (renewal.current ??= renew()), [renew]);

  const refresh = () => {
    renewal.current = null;
    setReload((count) => count + 1);
    void list.refetch();
  };

  const visible = size ? visibleItems(layout, viewport.view, size, MARGIN_PX) : [];
  let videos = visible.filter((item) => mediaKind(item.path) === 'video');
  if (lowMemory && size) {
    videos = nearestToCenter(videos, viewport.view, size, visibleOnScreen ? TOUCH_VIDEO_LIMIT : 0);
  }
  const originalLimit = lowMemory ? TOUCH_ORIGINAL_LIMIT : ORIGINAL_LIMIT;
  // The start view of a phone with a dense screen would else load originals on each scroll.
  const zoomedIn = !compact || viewport.view.scale > phone.startScale * 1.05;
  const sharp =
    size && visibleOnScreen && zoomedIn
      ? itemsWithOriginal(
          visible.filter((item) => mediaKind(item.path) === 'image'),
          {
            view: viewport.view,
            size,
            pixelRatio: window.devicePixelRatio,
            limit: originalLimit,
          },
        )
      : [];
  const originals = new Set(sharp.map((item) => item.path));
  const cellPixels = CELL_SIZE * viewport.view.scale;
  const pixelatedUpTo = Math.floor(cellPixels / PIXELATED_FROM_SCALE / PIXEL_STEP) * PIXEL_STEP;
  const loadedVideos = new Set(videos.map((item) => item.path));
  const openCount = (path: string) =>
    feedback.openCounts.get(mediaDocumentPath({ dir, path })) ?? 0;

  let notice = null;
  if (list.isLoading) {
    notice = <Notice title="Loading..." />;
  } else if (list.error) {
    notice = (
      <Notice title="Failed to list the folder" detail={list.error.message}>
        <Button variant="outline" className="pointer-coarse:h-10" onClick={refresh}>
          Retry
        </Button>
      </Notice>
    );
  } else if (files.length === 0) {
    notice = <Notice title="No images or videos in this folder" />;
  } else if (size && order.length === 0) {
    notice = <Notice title="No matching files" />;
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <GalleryToolbar
        compact={compact}
        dir={dir}
        count={order.length}
        truncated={list.data?.truncated ?? false}
        filter={filter}
        onFilter={setFilter}
        multi={multi}
        onToggleMulti={() => (multi ? clear() : setMulti(true))}
        isRefreshing={list.isFetching}
        onRefresh={refresh}
        scale={viewport.view.scale}
        onZoom={viewport.zoomBy}
        onFit={compact ? phone.reset : viewport.fit}
      />
      <div className="relative min-h-0 flex-1">
        <GalleryCanvas
          viewport={viewport}
          containerRef={canvasRef}
          layout={layout}
          rootName={fileNameOf(dir.replace(/\/+$/, ''))}
          // A tap next to an item must not drop a multi-selection.
          onClearSelection={multi ? () => {} : clear}
          flick={compact}
        >
          {visible.map((item) => (
            <GalleryItem
              key={item.path}
              dir={dir}
              item={item}
              ready={session.ready}
              original={originals.has(item.path)}
              pixelatedUpTo={pixelatedUpTo}
              reload={reload}
              loadVideo={loadedVideos.has(item.path)}
              multi={multi}
              selected={selection.selected.has(item.path)}
              openComments={openCount(item.path)}
              drawn={feedback.drawn.has(mediaDocumentPath({ dir, path: item.path }))}
              onRenew={renewOnce}
              onTap={tap}
              onLongPress={longPress}
              onOpen={open}
            />
          ))}
        </GalleryCanvas>
        {notice}
        {selected.length > 0 && (
          <GalleryPanel
            compact={compact}
            items={selected.map((path) => ({ dir, path, version: mtimes.get(path) ?? 0 }))}
            threads={feedback.comments.threads}
            actions={feedback.comments}
            openComments={selected.reduce((sum, path) => sum + openCount(path), 0)}
            onOpen={onOpen}
            onExpand={(path, covered) => {
              if (size) show(path, { width: size.width, height: size.height * (1 - covered) });
            }}
            onClear={clear}
          />
        )}
      </div>
    </div>
  );
}
