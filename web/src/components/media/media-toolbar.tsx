'use client';

import type { ComponentProps, ReactNode } from 'react';
import {
  RiAddLine,
  RiArrowGoBackLine,
  RiArrowLeftLine,
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiArrowRightUpLine,
  RiChat3Line,
  RiCheckboxBlankLine,
  RiCursorLine,
  RiDeleteBinLine,
  RiDownloadLine,
  RiFullscreenLine,
  RiGalleryLine,
  RiMapPinLine,
  RiPencilLine,
  RiSendPlaneLine,
  RiSubtractLine,
  RiText,
} from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { MARK_COLORS } from './mark-drawing';
import type { Tool } from './use-mark-tools';

export const TOOLS: Array<{ tool: Tool; label: string; icon: typeof RiCursorLine }> = [
  { tool: 'pan', label: 'Pan', icon: RiCursorLine },
  { tool: 'pin', label: 'Comment pin', icon: RiMapPinLine },
  { tool: 'pen', label: 'Pen', icon: RiPencilLine },
  { tool: 'arrow', label: 'Arrow', icon: RiArrowRightUpLine },
  { tool: 'box', label: 'Box', icon: RiCheckboxBlankLine },
  { tool: 'text', label: 'Text', icon: RiText },
];

export const COLOR_NAMES = ['Red', 'Yellow', 'Green', 'Blue', 'White'];

function ToolButton({
  label,
  children,
  className,
  ...props
}: ComponentProps<typeof Button> & { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          className={cn('aria-pressed:bg-muted pointer-coarse:size-10', className)}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function Divider() {
  return <span className="mx-1 h-4 w-px shrink-0 bg-border" />;
}

export interface MediaToolbarProps {
  name: string;
  onBack?: () => void;
  position?: { index: number; total: number };
  onStep: (step: number) => void;
  scale: number;
  onZoom: (factor: number) => void;
  onActualSize: () => void;
  onFit: () => void;
  tool: Tool;
  onTool: (tool: Tool) => void;
  color: string;
  onColor: (color: string) => void;
  marksReady: boolean;
  markCount: number;
  canUndo: boolean;
  onUndo: () => void;
  onClear: () => void;
  commentCount: number;
  commentsOpen: boolean;
  onToggleComments: () => void;
  onOpenGallery?: () => void;
  downloadUrl?: string;
  sending: boolean;
  target?: string;
  onSend: () => void;
}

export function MediaToolbar(props: MediaToolbarProps) {
  const { position, tool, color, marksReady } = props;

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border px-2 py-1">
        {props.onBack && (
          <ToolButton label="Back" onClick={props.onBack}>
            <RiArrowLeftLine />
          </ToolButton>
        )}
        <span className="min-w-0 max-w-48 truncate px-1 text-xs font-medium" title={props.name}>
          {props.name}
        </span>
        {position && (
          <>
            <ToolButton
              label="Previous"
              disabled={position.index === 0}
              onClick={() => props.onStep(-1)}
            >
              <RiArrowLeftSLine />
            </ToolButton>
            <span className="text-xs tabular-nums text-muted-foreground">
              {position.index + 1} / {position.total}
            </span>
            <ToolButton
              label="Next"
              disabled={position.index === position.total - 1}
              onClick={() => props.onStep(1)}
            >
              <RiArrowRightSLine />
            </ToolButton>
          </>
        )}
        <Divider />
        <ToolButton label="Zoom out" onClick={() => props.onZoom(1 / 1.25)}>
          <RiSubtractLine />
        </ToolButton>
        <ToolButton
          label="Actual size (100%)"
          className="w-auto min-w-12 px-1 tabular-nums pointer-coarse:w-auto"
          onClick={props.onActualSize}
        >
          {Math.round(props.scale * 100)}%
        </ToolButton>
        <ToolButton label="Zoom in" onClick={() => props.onZoom(1.25)}>
          <RiAddLine />
        </ToolButton>
        <ToolButton label="Fit" onClick={props.onFit}>
          <RiFullscreenLine />
        </ToolButton>
        <Divider />
        {TOOLS.map(({ tool: value, label, icon: Icon }) => (
          <ToolButton
            key={value}
            label={label}
            aria-pressed={tool === value}
            disabled={!marksReady && value !== 'pan' && value !== 'pin'}
            onClick={() => props.onTool(value)}
          >
            <Icon />
          </ToolButton>
        ))}
        {MARK_COLORS.map((value, index) => (
          <ToolButton
            key={value}
            label={COLOR_NAMES[index]}
            aria-pressed={color === value}
            onClick={() => props.onColor(value)}
          >
            <span
              className={cn('size-3.5 border border-border', color === value && 'ring-2 ring-ring')}
              style={{ backgroundColor: value }}
            />
          </ToolButton>
        ))}
        <ToolButton label="Undo drawing" disabled={!props.canUndo} onClick={props.onUndo}>
          <RiArrowGoBackLine />
        </ToolButton>
        <ToolButton label="Clear drawings" disabled={props.markCount === 0} onClick={props.onClear}>
          <RiDeleteBinLine />
        </ToolButton>
        <div className="ml-auto flex items-center gap-0.5">
          <ToolButton
            label="Comments"
            aria-pressed={props.commentsOpen}
            className="w-auto min-w-7 gap-1 px-1.5 pointer-coarse:w-auto pointer-coarse:min-w-10"
            onClick={props.onToggleComments}
          >
            <RiChat3Line />
            {props.commentCount > 0 && <span>{props.commentCount}</span>}
          </ToolButton>
          {props.onOpenGallery && (
            <ToolButton label="Open folder as gallery" onClick={props.onOpenGallery}>
              <RiGalleryLine />
            </ToolButton>
          )}
          {props.downloadUrl && (
            <ToolButton label="Download" asChild>
              <a href={props.downloadUrl} download={props.name}>
                <RiDownloadLine />
              </a>
            </ToolButton>
          )}
          <Button
            size="sm"
            className="pointer-coarse:h-10"
            disabled={props.sending}
            title={props.target ? `Send to ${props.target}` : 'Send to terminal'}
            onClick={props.onSend}
          >
            <RiSendPlaneLine />
            {props.sending ? 'Sending...' : 'Send to terminal'}
          </Button>
        </div>
      </div>
    </TooltipProvider>
  );
}
