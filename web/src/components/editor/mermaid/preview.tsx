"use client";

import { useEffect, useRef, useState } from "react";
import { useTheme } from "next-themes";
import { useThemeFlavor } from "@/components/theme-provider";
import { diagramWidth, renderDiagram, type MermaidTheme } from "./render";
import { ZoomPan } from "./zoom-pan";
import { cn } from "@/lib/utils";

interface MermaidPreviewProps {
  code: string;
  blockId: string;
  className?: string;
  /** Debounce delay in ms before rendering after `code` changes. */
  debounceMs?: number;
  /** Enables pan/zoom controls on the preview. Defaults to false. */
  interactive?: boolean;
  /** Show a fullscreen button in the control bar (only when interactive). */
  showFullscreen?: boolean;
  /** Called when the fullscreen button is clicked. */
  onFullscreen?: () => void;
  wheelZoomNeedsModifier?: boolean;
}

function getMermaidTheme(flavor: string, resolvedTheme: string | undefined): MermaidTheme {
  if (flavor === 'cyberpunk') return 'cyberpunk';
  if (resolvedTheme === 'dark') return 'dark';
  return 'default';
}

export function MermaidPreview({
  code,
  blockId,
  className,
  debounceMs = 300,
  interactive = false,
  showFullscreen = false,
  onFullscreen,
  wheelZoomNeedsModifier,
}: MermaidPreviewProps) {
  const { resolvedTheme } = useTheme();
  const { flavor } = useThemeFlavor();
  const theme = getMermaidTheme(flavor, resolvedTheme);

  // Last-good SVG is kept in state so the previous diagram remains visible
  // through transient parse errors. Accessing via state (not refs)
  // satisfies the react-hooks/refs rule and keeps renders pure.
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generationRef = useRef(0);

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);

    const generation = ++generationRef.current;
    timerRef.current = setTimeout(async () => {
      const result = await renderDiagram(blockId, code, theme);
      if (generationRef.current !== generation) return;
      if ('svg' in result) {
        setSvg(result.svg);
        setError(null);
      } else {
        // Keep last-good SVG visible (do not clear `svg`); only surface error.
        setError(result.error);
      }
    }, debounceMs);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [code, theme, blockId, debounceMs]);

  const hasContent = svg !== '';

  const naturalWidth = diagramWidth(svg);
  const svgHost = hasContent ? (
    <div
      className="mermaid-svg-host mx-auto w-full max-w-full [&>svg]:block [&>svg]:mx-auto [&>svg]:h-auto"
      style={naturalWidth ? { width: naturalWidth } : undefined}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  ) : null;

  const loadingOrError = (
    <>
      {!hasContent && !error && (
        <div className="text-xs text-muted-foreground text-center">Rendering...</div>
      )}
      {error && (
        <div className="mt-2 text-xs text-destructive font-mono whitespace-pre-wrap">
          {error}
        </div>
      )}
    </>
  );

  if (interactive) {
    return (
      <div
        className={cn('w-full min-h-24 relative overflow-hidden', className)}
        contentEditable={false}
      >
        {hasContent ? (
          <ZoomPan
            className="w-full h-full min-h-24"
            showFullscreen={showFullscreen}
            onFullscreen={onFullscreen}
            wheelZoomNeedsModifier={wheelZoomNeedsModifier}
          >
            {svgHost}
          </ZoomPan>
        ) : (
          <div className="p-4">{loadingOrError}</div>
        )}
        {hasContent && error && (
          <div className="px-4 pb-2 text-xs text-destructive font-mono whitespace-pre-wrap">
            {error}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn('w-full min-h-24 overflow-auto p-4', className)}
      contentEditable={false}
    >
      {svgHost}
      {loadingOrError}
    </div>
  );
}
