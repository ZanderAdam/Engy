'use client';

import { useState } from 'react';
import {
  useVirtualNavigate,
  useVirtualPathname,
  useVirtualSearchParams,
} from '@/components/tabs/tab-context';
import { cn } from '@/lib/utils';
import { MediaGallery } from './media-gallery';
import { MediaViewer } from './media-viewer';
import { useMediaList } from './use-gallery-data';

export function MediaPage() {
  const pathname = useVirtualPathname();
  const search = useVirtualSearchParams();
  const nav = useVirtualNavigate();
  const dir = search.get('dir') ?? '';
  const file = search.get('file');
  const list = useMediaList(dir);
  const files = list.data?.files ?? [];
  // A version that arrives after the picture would load it a second time.
  const [opened, setOpened] = useState<{ file: string; version?: number }>();
  if (file && opened?.file !== file) {
    setOpened({ file, version: files.find((entry) => entry.path === file)?.mtime });
  } else if (!file && opened) {
    setOpened(undefined);
  }

  if (!dir) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-center">
        <p className="text-sm text-muted-foreground">
          No folder. Pick &ldquo;View as gallery&rdquo; in the menu of a folder.
        </p>
      </div>
    );
  }

  const hrefFor = (path: string | null) => {
    const params = new URLSearchParams(search);
    if (path) params.set('file', path);
    else params.delete('file');
    return `${pathname}?${params}`;
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Hidden, not removed: the view and the selection stay for the way back. */}
      <div className={cn('min-h-0 flex-1', file && 'invisible')}>
        <MediaGallery
          key={dir}
          dir={dir}
          active={!file}
          onOpen={(path) => nav.push(hrefFor(path))}
        />
      </div>
      {file && (
        <div className="absolute inset-0 bg-background">
          <MediaViewer
            media={{ dir, path: file }}
            version={opened?.version}
            siblings={list.data?.files.map((entry) => entry.path)}
            onNavigate={(path) => nav.replace(hrefFor(path))}
            onBack={() => nav.replace(hrefFor(null))}
          />
        </div>
      )}
    </div>
  );
}
