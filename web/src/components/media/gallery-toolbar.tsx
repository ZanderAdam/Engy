'use client';

import { useState, type ComponentProps } from 'react';
import {
  RiAddLine,
  RiCloseLine,
  RiFullscreenLine,
  RiLoopLeftLine,
  RiSearchLine,
  RiSubtractLine,
} from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { fileNameOf } from './gallery-layout';

function IconButton({ label, ...props }: ComponentProps<typeof Button> & { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="aria-pressed:bg-muted pointer-coarse:size-10"
          aria-label={label}
          {...props}
        />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

interface GalleryToolbarProps {
  compact: boolean;
  dir: string;
  count: number;
  truncated: boolean;
  filter: string;
  onFilter: (filter: string) => void;
  multi: boolean;
  onToggleMulti: () => void;
  isRefreshing: boolean;
  onRefresh: () => void;
  scale: number;
  onZoom: (factor: number) => void;
  onFit: () => void;
}

export function GalleryToolbar(props: GalleryToolbarProps) {
  const { compact } = props;
  const [searching, setSearching] = useState(false);
  const showFilter = !compact || searching;
  const showName = !compact || !searching;

  const toggleSearch = () => {
    if (searching) props.onFilter('');
    setSearching(!searching);
  };

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        {showName && (
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="min-w-0 truncate text-xs font-medium" title={props.dir}>
              {compact ? fileNameOf(props.dir.replace(/\/+$/, '')) : props.dir}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {props.count} {props.count === 1 ? 'item' : 'items'}
            </span>
            {props.truncated && (
              <span className="shrink-0 text-xs text-orange-500">
                {compact ? 'cut' : 'list cut at the limit'}
              </span>
            )}
          </div>
        )}
        {showFilter && (
          <Input
            autoFocus={searching}
            value={props.filter}
            onChange={(event) => props.onFilter(event.target.value)}
            placeholder="Filter by name"
            aria-label="Filter by name"
            className={cn(
              'h-7 text-base md:text-xs pointer-coarse:h-10 pointer-coarse:text-base',
              compact ? 'min-w-0 flex-1' : 'w-40',
            )}
          />
        )}
        {compact && (
          <>
            <IconButton label={searching ? 'Close filter' : 'Filter'} onClick={toggleSearch}>
              {searching ? <RiCloseLine /> : <RiSearchLine />}
            </IconButton>
            <Button
              variant="ghost"
              size="sm"
              className={cn('pointer-coarse:h-10', props.multi && 'bg-muted')}
              aria-pressed={props.multi}
              onClick={props.onToggleMulti}
            >
              {props.multi ? 'Done' : 'Select'}
            </Button>
          </>
        )}
        <IconButton label="Refresh" disabled={props.isRefreshing} onClick={props.onRefresh}>
          <RiLoopLeftLine className={cn(props.isRefreshing && 'animate-spin')} />
        </IconButton>
        {!compact && (
          <>
            <IconButton label="Zoom out" onClick={() => props.onZoom(1 / 1.25)}>
              <RiSubtractLine />
            </IconButton>
            <span className="min-w-10 text-center text-xs text-muted-foreground tabular-nums">
              {Math.round(props.scale * 100)}%
            </span>
            <IconButton label="Zoom in" onClick={() => props.onZoom(1.25)}>
              <RiAddLine />
            </IconButton>
          </>
        )}
        <IconButton label="Fit" onClick={props.onFit}>
          <RiFullscreenLine />
        </IconButton>
      </div>
    </TooltipProvider>
  );
}
