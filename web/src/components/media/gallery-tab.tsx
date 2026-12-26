'use client';

import { useState } from 'react';
import {
  useVirtualNavigate,
  useVirtualPathname,
  useVirtualSearchParams,
} from '@/components/tabs/tab-context';
import { joinFolder } from '@/lib/media';
import { FolderMedia } from './folder-media';
import { MediaPaneActive, MediaPaneVisible } from './media-pane-active';

/** URL parameter with the absolute path of the open file, so that Back closes the viewer. */
export const OPEN_ITEM_PARAM = 'item';

interface GalleryTabProps {
  rootDir: string;
  /** Folder relative to `rootDir`, empty for `rootDir` itself. */
  folder: string;
  active: boolean;
  visible: boolean;
}

/** The gallery as a document tab. */
export function GalleryTab({ rootDir, folder, active, visible }: GalleryTabProps) {
  const dir = joinFolder(rootDir, folder);
  const pathname = useVirtualPathname();
  const search = useVirtualSearchParams();
  const nav = useVirtualNavigate();
  const item = search.get(OPEN_ITEM_PARAM);
  const [lastItem, setLastItem] = useState(item);
  const [file, setFile] = useState<string | null>(null);

  // The other gallery tabs keep their open file when the URL changes.
  if (item !== lastItem) {
    setLastItem(item);
    if (active) setFile(item?.startsWith(`${dir}/`) ? item.slice(dir.length + 1) : null);
  }

  const showFile = (next: string | null) => {
    setFile(next);
    const params = new URLSearchParams(search);
    if (next) params.set(OPEN_ITEM_PARAM, joinFolder(dir, next));
    else params.delete(OPEN_ITEM_PARAM);
    const href = `${pathname}?${params}`;
    if (next && !file) nav.push(href);
    else nav.replace(href);
  };

  return (
    <MediaPaneActive.Provider value={active}>
      <MediaPaneVisible.Provider value={visible}>
        <FolderMedia dir={dir} file={file} onFile={showFile} />
      </MediaPaneVisible.Provider>
    </MediaPaneActive.Provider>
  );
}
