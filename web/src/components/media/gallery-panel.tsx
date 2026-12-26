'use client';

import { useState } from 'react';
import { RiChat3Line, RiCloseLine, RiExpandDiagonalLine, RiSendPlaneLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { mediaDocumentPath, type MediaRef } from '@/lib/media';
import type { MediaThread } from '@/lib/media-feedback';
import { cn } from '@/lib/utils';
import { fileNameOf } from './gallery-layout';
import { MediaComments } from './media-comments';
import { useBottomBarMark } from './media-pane-active';
import type { MediaCommentActions } from './use-media-comments';
import { useSendMedia } from './use-send-media';

interface GalleryPanelProps {
  compact: boolean;
  items: (MediaRef & { version: number })[];
  threads: MediaThread[];
  actions: MediaCommentActions;
  openComments: number;
  onOpen: (path: string) => void;
  /** The comments of a phone cover this share of the canvas. */
  onExpand: (path: string, covered: number) => void;
  onClear: () => void;
}

const EXPANDED_SHARE = 0.7;
const TOUCH_BUTTONS = 'pointer-coarse:[&_button]:min-h-10 pointer-coarse:[&_button]:min-w-10';

/** A side panel on a wide screen, a bar that "Comment" expands on a phone. */
export function GalleryPanel({
  compact,
  items,
  threads,
  actions,
  openComments,
  onOpen,
  onExpand,
  onClear,
}: GalleryPanelProps) {
  const { send, sending, target } = useSendMedia();
  const bottomBarMark = useBottomBarMark();
  const keyboardInset = useKeyboardInset();
  const [expanded, setExpanded] = useState(false);
  const single = items.length === 1 ? items[0] : null;
  const showBody = !compact || (expanded && !!single);

  return (
    <aside
      aria-label="Selection"
      {...bottomBarMark}
      className={cn(
        'absolute flex flex-col border-border bg-background',
        compact
          ? 'inset-x-0 bottom-0 border-t pb-[env(safe-area-inset-bottom)]'
          : 'inset-y-0 right-0 w-72 border-l',
      )}
      style={
        compact
          ? { bottom: keyboardInset, height: showBody ? `${EXPANDED_SHARE * 100}%` : undefined }
          : undefined
      }
    >
      <div className="flex items-center gap-2 border-b border-border px-2 py-1 pointer-coarse:min-h-10">
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={single?.path}>
          {single ? fileNameOf(single.path) : `${items.length} selected`}
        </span>
        {openComments > 0 && (
          <span className="flex items-center gap-1 text-xs text-orange-500">
            <RiChat3Line className="size-3.5" />
            {openComments}
          </span>
        )}
        {single && !compact && (
          <Button variant="outline" size="xs" onClick={() => onOpen(single.path)}>
            <RiExpandDiagonalLine />
            Open
          </Button>
        )}
      </div>
      {/* Hidden, not removed: a half-typed comment stays when the layout changes. */}
      <div className={cn('min-h-0 flex-1', TOUCH_BUTTONS, !showBody && 'hidden')}>
        {single ? (
          <MediaComments
            key={mediaDocumentPath(single)}
            media={single}
            threads={threads}
            actions={actions}
          />
        ) : (
          <ul className="h-full overflow-y-auto p-2 text-xs">
            {items.map((item) => (
              <li key={item.path} className="truncate py-0.5" title={item.path}>
                {item.path}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex items-center gap-1 border-t border-border p-2">
        {single && compact && (
          <>
            <Button variant="outline" className="h-10" onClick={() => onOpen(single.path)}>
              <RiExpandDiagonalLine />
              Open
            </Button>
            <Button
              variant="outline"
              className="h-10"
              aria-expanded={expanded}
              onClick={() => {
                if (!expanded) onExpand(single.path, EXPANDED_SHARE);
                setExpanded(!expanded);
              }}
            >
              <RiChat3Line />
              Comment
            </Button>
          </>
        )}
        <Button
          className="flex-1 pointer-coarse:h-10"
          size="sm"
          disabled={sending}
          title={target ? `Send to ${target.title}` : 'Send to terminal'}
          onClick={() => void send(items)}
        >
          <RiSendPlaneLine />
          <SendLabel sending={sending} count={items.length} short={compact && !!single} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="pointer-coarse:min-w-10 pointer-coarse:h-10"
          aria-label="Clear selection"
          onClick={onClear}
        >
          <RiCloseLine />
          {!compact && 'Clear'}
        </Button>
      </div>
    </aside>
  );
}

function SendLabel({ sending, count, short }: { sending: boolean; count: number; short: boolean }) {
  if (sending) return 'Sending...';
  return short ? 'Send' : `Send to terminal (${count})`;
}
