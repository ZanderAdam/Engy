'use client';

import { useState } from 'react';
import { RiDownloadLine, RiFullscreenLine } from '@remixicon/react';
import { imageSize } from '@/components/media/natural-size';
import { useViewport } from '@/components/media/use-viewport';
import type { Size } from '@/components/media/viewport';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

interface ImagePreviewProps {
  /** `data:` URI of the image to display. */
  dataUri: string;
  /** File name shown in the header and used as the download name. */
  fileName: string;
}

/** Read-only image with zoom and pan, for content that has no media URL. */
export function ImagePreview({ dataUri, fileName }: ImagePreviewProps) {
  const [content, setContent] = useState<Size | null>(null);
  const { containerRef, view, fit, panHandlers } = useViewport({ content });

  return (
    <div className="flex h-full w-full flex-col">
      <div className="flex items-center gap-1 border-b border-border px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{fileName}</span>
        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="pointer-coarse:size-10"
                aria-label="Fit"
                onClick={fit}
              >
                <RiFullscreenLine />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              <p>Fit</p>
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button asChild variant="ghost" size="icon-xs" className="pointer-coarse:size-10">
                <a href={dataUri} download={fileName} aria-label="Download image">
                  <RiDownloadLine />
                </a>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              <p>Download image</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
      <div
        ref={containerRef}
        className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden bg-muted/30 select-none"
        {...panHandlers}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- zoomed by CSS transform */}
        <img
          src={dataUri}
          alt={fileName}
          draggable={false}
          className="absolute top-0 left-0 max-w-none origin-top-left"
          style={{
            width: content?.width,
            height: content?.height,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            visibility: content ? 'visible' : 'hidden',
          }}
          onLoad={(event) => setContent(imageSize(event.currentTarget))}
        />
      </div>
    </div>
  );
}
