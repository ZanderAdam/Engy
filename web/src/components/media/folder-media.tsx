'use client';

import { useContext, useState } from 'react';
import { cn } from '@/lib/utils';
import { MediaGallery } from './media-gallery';
import { MediaPaneActive, MediaPaneVisible } from './media-pane-active';
import { MediaViewer } from './media-viewer';
import { useMediaList } from './use-gallery-data';

interface FolderMediaProps {
  dir: string;
  /** Path in `dir` of the file on screen. Null shows the gallery. */
  file: string | null;
  onFile: (file: string | null) => void;
}

/** The gallery of a folder, with the viewer over it while a file is open. */
export function FolderMedia({ dir, file, onFile }: FolderMediaProps) {
  const paneActive = useContext(MediaPaneActive);
  const paneVisible = useContext(MediaPaneVisible);
  const list = useMediaList(dir);
  const files = list.data?.files ?? [];
  // A version that arrives after the picture would load it a second time.
  const [opened, setOpened] = useState<{ file: string; version?: number }>();
  if (file && opened?.file !== file) {
    setOpened({ file, version: files.find((entry) => entry.path === file)?.mtime });
  } else if (!file && opened) {
    setOpened(undefined);
  }

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {/* Hidden, not removed: the view and the selection stay for the way back. */}
      <div className={cn('min-h-0 flex-1', file && 'invisible')}>
        <MediaGallery
          key={dir}
          dir={dir}
          active={paneActive && !file}
          visible={paneVisible && !file}
          onOpen={onFile}
        />
      </div>
      {file && (
        <div className="absolute inset-0 bg-background">
          <MediaViewer
            media={{ dir, path: file }}
            version={opened?.version}
            siblings={list.data?.files.map((entry) => entry.path)}
            onNavigate={onFile}
            onBack={() => onFile(null)}
          />
        </div>
      )}
    </div>
  );
}
