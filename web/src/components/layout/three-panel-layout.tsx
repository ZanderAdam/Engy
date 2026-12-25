'use client';

import { useEffect, useCallback, useMemo, useRef, useState } from 'react';
import { RiArrowLeftSLine, RiArrowRightSLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { useOptionalMobileOverlay } from './mobile-overlay-context';
import { FilesDrawerContext } from './files-drawer-context';
import { MobileFilesSheet } from './mobile-files-sheet';
import {
  PanelMaximizeContext,
  ShowCenterContext,
  type PanelMaximizeValue,
} from './panel-maximize-context';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { usePanelResize, type PanelConfig } from '@/lib/hooks/use-panel-resize';
import { releaseTerminalFocus } from '@/lib/keyboard';
import { shortcutKeys, useShortcut, type ShortcutId } from '@/lib/shortcuts';

interface ThreePanelLayoutProps {
  left?: PanelConfig;
  right?: PanelConfig;
  leftContent?: React.ReactNode;
  centerContent: React.ReactNode;
  rightContent?: React.ReactNode;
  // Rendered immediately left of the right panel (desktop), receiving the
  // panel's collapse state so it can own the collapse control. Because it sits
  // before the collapsible panel, it lands at the screen edge when that panel
  // collapses to zero width — no repositioning logic needed. When provided, the
  // legacy collapse-button column is replaced by a bare resize handle + the rail.
  rightRail?: (controls: {
    collapsed: boolean;
    setCollapsed: (collapsed: boolean) => void;
  }) => React.ReactNode;
  leftCollapsed?: boolean;
  onLeftCollapsedChange?: (collapsed: boolean) => void;
  rightCollapsed?: boolean;
  onRightCollapsedChange?: (collapsed: boolean) => void;
  leftWidth?: number;
  leftWidthKey?: number;
  leftShortcut?: ShortcutId;
  rightShortcut?: ShortcutId;
  rightMaximizeShortcut?: ShortcutId;
  isMobile?: boolean;
  className?: string;
}

function ShortcutButton({
  onClick,
  side,
  label,
  keys,
  icon: Icon,
}: {
  onClick: () => void;
  side: 'left' | 'right';
  label: string;
  keys: string[];
  icon: typeof RiArrowLeftSLine;
}) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            onClick={onClick}
            aria-label={label}
            className="h-8 w-8 p-0"
          >
            <Icon className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side={side}>
          <span className="flex items-center gap-1.5">
            {label}
            <KbdGroup>
              {keys.map((k, i) => (
                <span key={k} className="flex items-center gap-0.5">
                  {i > 0 && <span className="text-[10px] opacity-60">+</span>}
                  <Kbd>{k}</Kbd>
                </span>
              ))}
            </KbdGroup>
          </span>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

// A hairline reads well but is a poor pointer target. The element itself is a
// transparent 12px column that owns the grab area — widening it in layout
// rather than overlaying the neighbours keeps sibling clicks intact — and the
// visible line is drawn centred inside it.
function ResizeHandle({
  panel,
  onCollapse,
  label,
  className,
}: {
  panel: { isResizing: boolean; handleMouseDown: (e: React.MouseEvent) => void };
  onCollapse: () => void;
  label: string;
  className?: string;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      className={cn(
        'relative w-3 cursor-col-resize',
        "after:absolute after:inset-y-0 after:left-1/2 after:w-1 after:-translate-x-1/2 after:content-[''] after:bg-border after:transition-colors after:pointer-events-none",
        'hover:after:bg-blue-500',
        panel.isResizing && 'after:bg-blue-500',
        className,
      )}
      onMouseDown={panel.handleMouseDown}
      onDoubleClick={onCollapse}
      title={label}
    />
  );
}

export function ThreePanelLayout({
  left,
  right,
  leftContent,
  centerContent,
  rightContent,
  rightRail,
  leftCollapsed: controlledLeftCollapsed,
  onLeftCollapsedChange,
  rightCollapsed: controlledRightCollapsed,
  onRightCollapsedChange,
  leftWidth: controlledLeftWidth,
  leftWidthKey,
  leftShortcut = 'toggleLeftPanel',
  rightShortcut = 'toggleRightPanel',
  rightMaximizeShortcut,
  isMobile = false,
  className,
}: ThreePanelLayoutProps) {
  const {
    left: leftPanel,
    right: rightPanel,
    containerRef,
  } = usePanelResize(isMobile ? {} : { left, right });

  const setLeftPanelWidth = leftPanel?.setWidth;
  useEffect(() => {
    if (controlledLeftWidth !== undefined && setLeftPanelWidth) {
      setLeftPanelWidth(controlledLeftWidth);
    }
  }, [controlledLeftWidth, setLeftPanelWidth, leftWidthKey]);

  const isLeftCollapsed = controlledLeftCollapsed ?? leftPanel?.collapsed ?? false;
  const isRightCollapsed = controlledRightCollapsed ?? rightPanel?.collapsed ?? false;

  const setLeftCollapsed = useCallback(
    (collapsed: boolean) => {
      if (onLeftCollapsedChange) {
        onLeftCollapsedChange(collapsed);
      } else {
        leftPanel?.setCollapsed(collapsed);
      }
    },
    [onLeftCollapsedChange, leftPanel],
  );

  const closeLeftSheet = useCallback(() => setLeftCollapsed(true), [setLeftCollapsed]);

  const setRightCollapsed = useCallback(
    (collapsed: boolean) => {
      if (onRightCollapsedChange) {
        onRightCollapsedChange(collapsed);
      } else {
        rightPanel?.setCollapsed(collapsed);
      }
    },
    [onRightCollapsedChange, rightPanel],
  );

  const leftKeys = useMemo(() => shortcutKeys(leftShortcut), [leftShortcut]);
  const rightKeys = useMemo(() => shortcutKeys(rightShortcut), [rightShortcut]);

  const rightContentRef = useRef<HTMLDivElement>(null);
  const isOnScreen = () => (containerRef.current?.offsetWidth ?? 0) > 0;

  useShortcut(
    leftShortcut,
    () => {
      if (isOnScreen()) setLeftCollapsed(!isLeftCollapsed);
    },
    !!leftPanel,
  );

  useShortcut(
    rightShortcut,
    () => {
      if (!isOnScreen()) return;
      if (!isRightCollapsed && rightContentRef.current) {
        releaseTerminalFocus(rightContentRef.current);
      }
      setRightCollapsed(!isRightCollapsed);
    },
    !!rightPanel,
  );

  const maximizeStorageKey = right?.storageKey && `${right.storageKey}-maximized`;
  const [rightMaximized, setRightMaximized] = useState(false);

  useEffect(() => {
    if (!maximizeStorageKey) return;
    // Read after mount: the server render has no localStorage.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRightMaximized(localStorage.getItem(maximizeStorageKey) === 'true');
  }, [maximizeStorageKey]);

  const canMaximizeRight = !!rightMaximizeShortcut && !!rightPanel && !isMobile;
  const centerHidden = canMaximizeRight && rightMaximized && !isRightCollapsed;

  const toggleCenterHidden = useCallback(() => {
    const maximized = !centerHidden;
    setRightMaximized(maximized);
    if (maximizeStorageKey) localStorage.setItem(maximizeStorageKey, String(maximized));
    if (isRightCollapsed) setRightCollapsed(false);
  }, [centerHidden, maximizeStorageKey, isRightCollapsed, setRightCollapsed]);

  useShortcut(
    rightMaximizeShortcut ?? 'toggleTerminalMaximize',
    () => {
      if (isOnScreen()) toggleCenterHidden();
    },
    canMaximizeRight,
  );

  const maximizeValue = useMemo<PanelMaximizeValue | null>(
    () =>
      canMaximizeRight && rightMaximizeShortcut
        ? { maximized: centerHidden, toggle: toggleCenterHidden, shortcut: rightMaximizeShortcut }
        : null,
    [canMaximizeRight, rightMaximizeShortcut, centerHidden, toggleCenterHidden],
  );

  const showCenter = useCallback(() => {
    if (centerHidden) toggleCenterHidden();
  }, [centerHidden, toggleCenterHidden]);

  const rightHostWidth = centerHidden ? undefined : rightPanel?.width;

  const hasLeft = !!left;
  const hasRight = !!right;
  const rightPanelExpanded = hasRight && !isRightCollapsed;

  const mobileOverlay = useOptionalMobileOverlay();
  const useMobileOverlayFiles = isMobile && hasLeft && !!mobileOverlay;

  return (
    <div ref={containerRef} className={cn('flex overflow-hidden relative', className)}>
      {/* Left panel */}
      {leftPanel && !isMobile && !centerHidden && (
        <>
          <div
            className={cn(
              // The transition is disabled while drag-resizing so the panel
              // tracks the pointer instead of lagging 200ms behind it.
              !leftPanel.isResizing && 'transition-[width] duration-200 ease-in-out',
              isLeftCollapsed ? 'w-0 overflow-hidden' : '',
            )}
            style={{
              width: isLeftCollapsed ? 0 : leftPanel.width,
              visibility: isLeftCollapsed ? 'hidden' : 'visible',
            }}
          >
            {leftContent}
          </div>

          {isLeftCollapsed && (
            <div className="flex items-start pt-2">
              <ShortcutButton
                onClick={() => setLeftCollapsed(false)}
                side="right"
                label="Show sidebar"
                keys={leftKeys}
                icon={RiArrowRightSLine}
              />
            </div>
          )}

          {!isLeftCollapsed && (
            <div className="flex flex-col items-center flex-shrink-0">
              <ShortcutButton
                onClick={() => setLeftCollapsed(true)}
                side="right"
                label="Collapse sidebar"
                keys={leftKeys}
                icon={RiArrowLeftSLine}
              />
              <ResizeHandle
                panel={leftPanel}
                onCollapse={() => setLeftCollapsed(true)}
                label="Drag to resize sidebar"
                className="flex-1"
              />
            </div>
          )}
        </>
      )}

      {hasLeft && isMobile && useMobileOverlayFiles && (
        <MobileFilesSheet>{leftContent}</MobileFilesSheet>
      )}

      {hasLeft && isMobile && !useMobileOverlayFiles && (
        <>
          {isLeftCollapsed && (
            <div className="absolute left-1 top-1 z-10">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLeftCollapsed(false)}
                className="h-6 w-6 p-0 opacity-70"
                aria-label="Show sidebar"
              >
                <RiArrowRightSLine className="size-3" />
              </Button>
            </div>
          )}
          <Sheet open={!isLeftCollapsed} onOpenChange={(open) => setLeftCollapsed(!open)}>
            <SheetContent side="left" className="w-3/4 max-w-[300px] p-0" showCloseButton={false}>
              <SheetTitle className="sr-only">Sidebar</SheetTitle>
              <FilesDrawerContext.Provider value={closeLeftSheet}>
                {leftContent}
              </FilesDrawerContext.Provider>
            </SheetContent>
          </Sheet>
        </>
      )}

      {/* Center content — hidden on mobile only when the inline right panel is
          shown in its place (no overlay). In overlay mode the terminal is a
          full-screen Sheet, so the center must stay mounted/visible underneath —
          otherwise closing the overlay leaves a blank screen. */}
      <div
        className={cn(
          'flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden',
          isMobile && rightPanelExpanded && !mobileOverlay && 'hidden',
          centerHidden && 'hidden',
        )}
      >
        <ShowCenterContext.Provider value={showCenter}>{centerContent}</ShowCenterContext.Provider>
      </div>

      {/* Right panel — desktop: fixed width (fills the row when maximized), mobile: full width */}
      {rightPanel && !isMobile && (
        <>
          {rightRail ? (
            // Rail owns the collapse control; only the bare resize handle lives
            // here, as the leftmost edge (no handle when collapsed — nothing to
            // resize).
            !isRightCollapsed &&
            !centerHidden && (
              <ResizeHandle
                panel={rightPanel}
                onCollapse={() => setRightCollapsed(true)}
                label="Drag to resize panel"
                className="flex-shrink-0"
              />
            )
          ) : (
            <>
              {!isRightCollapsed && (
                <div className="flex flex-col items-center flex-shrink-0">
                  <ShortcutButton
                    onClick={() => setRightCollapsed(true)}
                    side="left"
                    label="Collapse panel"
                    keys={rightKeys}
                    icon={RiArrowRightSLine}
                  />
                  {!centerHidden && (
                    <ResizeHandle
                      panel={rightPanel}
                      onCollapse={() => setRightCollapsed(true)}
                      label="Drag to resize panel"
                      className="flex-1"
                    />
                  )}
                </div>
              )}

              {isRightCollapsed && (
                <div className="flex items-start pt-2">
                  <ShortcutButton
                    onClick={() => setRightCollapsed(false)}
                    side="left"
                    label="Show panel"
                    keys={rightKeys}
                    icon={RiArrowLeftSLine}
                  />
                </div>
              )}
            </>
          )}

          {rightRail?.({ collapsed: isRightCollapsed, setCollapsed: setRightCollapsed })}

          {/* Collapse/expand only animates this clip wrapper. The inner host
              keeps its fixed width so panel content (dockview terminals) never
              lays out through zero or mid-transition widths — those degenerate
              layouts left xterm overlays stuck at sliver sizes. The transition
              is disabled while drag-resizing so both divs track the pointer.
              Maximize swaps both divs to flex-1 in one step: a width
              transition does not interpolate to or from `auto`. */}
          <div
            className={cn(
              'flex min-h-0 overflow-hidden',
              centerHidden ? 'min-w-0 flex-1' : 'flex-shrink-0',
              !rightPanel.isResizing && 'transition-[width] duration-200 ease-in-out',
            )}
            style={{
              width: isRightCollapsed ? 0 : rightHostWidth,
              visibility: isRightCollapsed ? 'hidden' : 'visible',
            }}
          >
            <div
              ref={rightContentRef}
              className={cn(
                'flex flex-col min-h-0',
                centerHidden ? 'min-w-0 flex-1' : 'flex-shrink-0',
                !isRightCollapsed && 'border-l',
              )}
              style={{ width: rightHostWidth }}
            >
              <PanelMaximizeContext.Provider value={maximizeValue}>
                {rightContent}
              </PanelMaximizeContext.Provider>
            </div>
          </div>
        </>
      )}

      {hasRight && isMobile && !mobileOverlay && (
        <>
          <div className="flex items-start pt-2 flex-shrink-0">
            <ShortcutButton
              onClick={() => setRightCollapsed(!isRightCollapsed)}
              side="left"
              label={isRightCollapsed ? 'Show panel' : 'Collapse panel'}
              keys={rightKeys}
              icon={isRightCollapsed ? RiArrowLeftSLine : RiArrowRightSLine}
            />
          </div>
          {!isRightCollapsed && (
            <div className="flex flex-1 flex-col min-h-0 border-l">{rightContent}</div>
          )}
        </>
      )}
    </div>
  );
}
