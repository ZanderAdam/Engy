'use client';

import type { ComponentProps } from 'react';
import {
  RiArrowGoBackLine,
  RiArrowLeftLine,
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiChat3Line,
  RiDeleteBinLine,
  RiDownloadLine,
  RiFullscreenLine,
  RiGalleryLine,
  RiMore2Line,
  RiSendPlaneLine,
  RiZoomInLine,
} from '@remixicon/react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { MARK_COLORS } from './mark-drawing';
import { useBottomBarMark } from './media-pane-active';
import { COLOR_NAMES, TOOLS, type MediaToolbarProps } from './media-toolbar';

function TouchButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn('size-10 aria-pressed:bg-muted', className)}
      {...props}
    />
  );
}

export function PhoneTopBar(props: MediaToolbarProps) {
  const { position } = props;

  return (
    <div className="flex shrink-0 items-center border-b border-border px-1">
      {props.onBack && (
        <TouchButton aria-label="Back" onClick={props.onBack}>
          <RiArrowLeftLine />
        </TouchButton>
      )}
      <span className="min-w-0 flex-1 truncate px-1 text-xs font-medium">{props.name}</span>
      {position && (
        <>
          <TouchButton
            aria-label="Previous"
            disabled={position.index === 0}
            onClick={() => props.onStep(-1)}
          >
            <RiArrowLeftSLine />
          </TouchButton>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {position.index + 1} / {position.total}
          </span>
          <TouchButton
            aria-label="Next"
            disabled={position.index === position.total - 1}
            onClick={() => props.onStep(1)}
          >
            <RiArrowRightSLine />
          </TouchButton>
        </>
      )}
      <TouchButton
        aria-label="Comments"
        aria-pressed={props.commentsOpen}
        className="w-auto min-w-10 gap-1 px-2"
        onClick={props.onToggleComments}
      >
        <RiChat3Line />
        {props.commentCount > 0 && <span>{props.commentCount}</span>}
      </TouchButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <TouchButton aria-label="More">
            <RiMore2Line />
          </TouchButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52 [&>*]:min-h-10">
          <DropdownMenuItem onSelect={props.onFit}>
            <RiFullscreenLine />
            Fit to screen
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={props.onActualSize}>
            <RiZoomInLine />
            Actual size (now {Math.round(props.scale * 100)}%)
          </DropdownMenuItem>
          {props.onOpenGallery && (
            <DropdownMenuItem onSelect={props.onOpenGallery}>
              <RiGalleryLine />
              Open folder as gallery
            </DropdownMenuItem>
          )}
          {props.downloadUrl && (
            <DropdownMenuItem asChild>
              <a href={props.downloadUrl} download={props.name}>
                <RiDownloadLine />
                Download
              </a>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            variant="destructive"
            disabled={props.markCount === 0}
            onSelect={props.onClear}
          >
            <RiDeleteBinLine />
            Clear drawings
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Within thumb reach: the tools, undo and Send. Colours show only while drawing. */
export function PhoneToolBar(props: MediaToolbarProps) {
  const { tool, color, marksReady } = props;
  const bottomBarMark = useBottomBarMark();
  const drawing = tool !== 'pan' && tool !== 'pin';

  return (
    <div
      {...bottomBarMark}
      className="shrink-0 touch-manipulation border-t border-border pb-[env(safe-area-inset-bottom)]"
    >
      {drawing && !props.commentsOpen && (
        <div className="flex justify-center gap-2 border-b border-border py-0.5">
          {MARK_COLORS.map((value, index) => (
            <TouchButton
              key={value}
              aria-label={COLOR_NAMES[index]}
              aria-pressed={color === value}
              onClick={() => props.onColor(value)}
            >
              <span
                className={cn('size-5 border border-border', color === value && 'ring-2 ring-ring')}
                style={{ backgroundColor: value }}
              />
            </TouchButton>
          ))}
        </div>
      )}
      <div className="flex items-center px-0.5 py-1">
        {TOOLS.map(({ tool: value, label, icon: Icon }) => (
          <TouchButton
            key={value}
            aria-label={label}
            aria-pressed={tool === value}
            className="min-w-0 flex-1"
            disabled={!marksReady && value !== 'pan' && value !== 'pin'}
            onClick={() => props.onTool(value)}
          >
            <Icon />
          </TouchButton>
        ))}
        <TouchButton
          aria-label="Undo drawing"
          className="min-w-0 flex-1"
          disabled={!props.canUndo}
          onClick={props.onUndo}
        >
          <RiArrowGoBackLine />
        </TouchButton>
        <Button className="ml-0.5 h-10 shrink-0" disabled={props.sending} onClick={props.onSend}>
          <RiSendPlaneLine />
          {props.sending ? '...' : 'Send'}
        </Button>
      </div>
    </div>
  );
}
