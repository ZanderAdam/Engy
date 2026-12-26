'use client';

import { useCallback, useState } from 'react';
import { useVirtualParams } from '@/components/tabs/tab-context';
import { useOnFileChange, useWatchPaths } from '@/contexts/events-context';
import { trpc } from '@/lib/trpc';
import { fileNameOf, folderOf } from './gallery-layout';
import { MediaViewer } from './media-viewer';
import { ArrowKeysEnabled } from './use-arrow-keys';
import { useMediaList } from './use-gallery-data';
import { joinFolder, useOpenGallery } from './use-open-gallery';

interface FileMediaViewerProps {
  rootDir: string;
  /** Path of the image or video relative to `rootDir`. */
  filePath: string;
  /** Opens another media file of the same folder. Absent: no previous and next. */
  onOpenFile?: (filePath: string) => void;
  /** False for a viewer that is on screen but does not have the focus. */
  keyboard?: boolean;
}

/** The media viewer for a file that a file tree opened. */
export function FileMediaViewer({
  rootDir,
  filePath,
  onOpenFile,
  keyboard = true,
}: FileMediaViewerProps) {
  const folder = folderOf(filePath);
  const dir = joinFolder(rootDir, folder);
  const absolutePath = joinFolder(rootDir, filePath);

  const { workspace } = useVirtualParams<{ workspace: string }>();
  const openGallery = useOpenGallery();
  const utils = trpc.useUtils();
  const list = useMediaList(dir, { recursive: false });
  const [changed, setChanged] = useState<{ path: string; version: number }>();

  useWatchPaths(workspace, [absolutePath]);
  useOnFileChange(
    useCallback(
      (changedPath: string) => {
        if (changedPath !== absolutePath) return;
        setChanged({ path: absolutePath, version: Date.now() });
        void utils.media.list.invalidate({ dir });
      },
      [absolutePath, dir, utils],
    ),
  );

  return (
    <ArrowKeysEnabled.Provider value={keyboard}>
      <MediaViewer
        media={{ dir, path: fileNameOf(filePath) }}
        version={changed?.path === absolutePath ? changed.version : undefined}
        siblings={list.data?.files.map((file) => file.path)}
        onNavigate={onOpenFile && ((next) => onOpenFile(folder ? `${folder}/${next}` : next))}
        onOpenGallery={() => openGallery(dir)}
      />
    </ArrowKeysEnabled.Provider>
  );
}
