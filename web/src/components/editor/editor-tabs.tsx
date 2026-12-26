'use client';

import { RiArrowLeftSLine, RiArrowRightSLine, RiCloseLine } from '@remixicon/react';
import { tabLabel } from '@/components/docs/doc-view';
import { cn } from '@/lib/utils';
import { TabCloseMenu } from '@/components/tabs/tab-close-menu';
import type { EditorTabsController } from './use-editor-tabs';

interface EditorTabsProps {
  tabs: string[];
  active: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
  onCloseOthers: (path: string) => void;
  onCloseToRight: (path: string) => void;
  onCloseAll: () => void;
  onBack: () => void;
  onForward: () => void;
}

function EditorTabs({
  tabs,
  active,
  canGoBack,
  canGoForward,
  onSelect,
  onClose,
  onCloseOthers,
  onCloseToRight,
  onCloseAll,
  onBack,
  onForward,
}: EditorTabsProps) {
  return (
    <div className="flex min-h-[34px] items-stretch border-b border-border bg-background">
      <div className="flex shrink-0 items-center border-r border-border">
        <button
          type="button"
          aria-label="Navigate back"
          disabled={!canGoBack}
          onClick={onBack}
          className="flex h-full items-center px-1 text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:hover:text-muted-foreground"
        >
          <RiArrowLeftSLine className="size-4" />
        </button>
        <button
          type="button"
          aria-label="Navigate forward"
          disabled={!canGoForward}
          onClick={onForward}
          className="flex h-full items-center px-1 text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:hover:text-muted-foreground"
        >
          <RiArrowRightSLine className="size-4" />
        </button>
      </div>

      <div className="flex flex-1 items-stretch overflow-x-auto">
        {tabs.map((path, index) => {
          const isActive = path === active;
          return (
            <TabCloseMenu
              key={path}
              tabCount={tabs.length}
              isLast={index === tabs.length - 1}
              onClose={() => onClose(path)}
              onCloseOthers={() => onCloseOthers(path)}
              onCloseToRight={() => onCloseToRight(path)}
              onCloseAll={onCloseAll}
            >
              <div
                onClick={() => onSelect(path)}
                title={path}
                className={cn(
                  'group flex shrink-0 cursor-pointer items-center gap-1.5 border-r border-border px-3 text-xs max-md:min-w-30 max-md:pr-1',
                  isActive
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                )}
              >
                <span className="font-mono">{tabLabel(path)}</span>
                <button
                  type="button"
                  aria-label={`Close ${tabLabel(path)}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose(path);
                  }}
                  className="flex size-4 items-center justify-center rounded-sm text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:opacity-100 max-md:ml-auto max-md:size-8 max-md:opacity-100"
                >
                  <RiCloseLine className="size-3.5" />
                </button>
              </div>
            </TabCloseMenu>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Renders the tab bar for a {@link EditorTabsController}, or nothing when no
 * files are open. Lets the Code and Diffs pages mount tabs with a single line
 * instead of re-wiring every action prop.
 */
export function EditorTabsBar({ tabs }: { tabs: EditorTabsController }) {
  if (tabs.state.tabs.length === 0) return null;
  return (
    <EditorTabs
      tabs={tabs.state.tabs}
      active={tabs.active}
      canGoBack={tabs.canBack}
      canGoForward={tabs.canForward}
      onSelect={tabs.open}
      onClose={tabs.close}
      onCloseOthers={tabs.closeOthers}
      onCloseToRight={tabs.closeToRight}
      onCloseAll={tabs.reset}
      onBack={tabs.back}
      onForward={tabs.forward}
    />
  );
}
