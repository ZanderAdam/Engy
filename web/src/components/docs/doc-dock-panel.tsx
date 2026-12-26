'use client';

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import { trpc } from '@/lib/trpc';
import { DynamicDocumentEditor } from '@/components/editor/dynamic-document-editor';
import { EngyThreadStore } from '@/components/editor/document-editor';
import { FileContentPreview } from '@/components/editor/file-content-preview';
import { GalleryTab } from '@/components/media/gallery-tab';
import { FileMediaViewer } from '@/components/media/file-media-viewer';
import { usePanelActive, usePanelVisible } from './use-panel-active';
import { fileView, galleryFolder, galleryTabPath } from './doc-view';
import { useOnFileChange, useWatchPaths } from '@/contexts/events-context';
import { useDocDock } from './doc-dock-context';
import { usePanelOutline } from './use-panel-outline';
import { resolveDocLink } from './resolve-doc-link';
import type { DocPanelParams } from './types';

export function WorkspaceDocDockPanel({ params, api }: IDockviewPanelProps<DocPanelParams>) {
  const { scope, repos, openDoc, renameDoc } = useDocDock();
  const isActive = usePanelActive(api);
  const isVisible = usePanelVisible(api);
  const { editorRef, onOutlineChange } = usePanelOutline(api);
  const { workspaceSlug, rootDir } = scope;
  const filePath = params.tab.filePath;
  const kind = fileView(filePath);

  // Non-markdown tabs render no editor, so clear the outline rather than leave
  // a previously-active document's headings showing.
  useEffect(() => {
    if (kind !== 'markdown') onOutlineChange([]);
  }, [kind, onOutlineChange]);

  const utils = trpc.useUtils();

  useWatchPaths(workspaceSlug, kind === 'gallery' ? [] : [`${rootDir}/${filePath}`]);

  useOnFileChange(
    useCallback(
      (changedPath: string) => {
        if (!changedPath.endsWith('/' + filePath)) return;
        if (kind === 'markdown' || kind === 'text') {
          utils.dir.read.invalidate({ dirPath: rootDir, filePath });
        }
      },
      [utils, rootDir, filePath, kind],
    ),
  );

  const threadStore = useMemo(
    () => (kind === 'markdown' ? new EngyThreadStore(workspaceSlug, filePath) : undefined),
    [workspaceSlug, filePath, kind],
  );

  const {
    data: fileData,
    isLoading,
    error,
  } = trpc.dir.read.useQuery(
    { dirPath: rootDir, filePath },
    { enabled: kind === 'markdown' || kind === 'text' },
  );

  const writeMutation = trpc.dir.write.useMutation({
    onSuccess: () => utils.dir.read.invalidate({ dirPath: rootDir, filePath }),
  });

  const mutateRef = useRef(writeMutation.mutate);
  useEffect(() => {
    mutateRef.current = writeMutation.mutate;
  }, [writeMutation.mutate]);

  const handleSave = useCallback(
    (content: string) => {
      mutateRef.current({ dirPath: rootDir, filePath, content });
    },
    [rootDir, filePath],
  );

  // Only wired to the markdown editor, whose content comes from dir.read.
  const handleRefresh = useCallback(() => {
    utils.dir.read.invalidate({ dirPath: rootDir, filePath });
  }, [utils, rootDir, filePath]);

  const handleLinkClick = useCallback(
    (href: string) => {
      const target = resolveDocLink(filePath, href);
      if (!target) return false;
      openDoc(target);
      return true;
    },
    [filePath, openDoc],
  );

  const fileName = filePath.split('/').pop() ?? filePath;

  if (kind === 'gallery') {
    return (
      <GalleryTab
        rootDir={rootDir}
        folder={galleryFolder(filePath)}
        active={isActive}
        visible={isVisible}
      />
    );
  }

  if (kind === 'media') {
    return (
      <FileMediaViewer
        rootDir={rootDir}
        filePath={filePath}
        onOpenFile={(next) => renameDoc(filePath, next)}
        onOpenGallery={(folder) => openDoc(galleryTabPath(folder))}
        active={isActive}
        visible={isVisible}
      />
    );
  }

  return (
    <FileContentPreview
      kind={kind}
      fileName={fileName}
      fileLoading={isLoading}
      fileError={error}
      textContent={fileData?.content ?? ''}
      textKey={filePath}
      onSaveText={handleSave}
      livePages
    >
      <DynamicDocumentEditor
        ref={editorRef}
        initialMarkdown={fileData?.content ?? ''}
        onSave={handleSave}
        comments={true}
        threadStore={threadStore}
        filePath={filePath}
        mentionDirs={repos.length > 0 ? repos : undefined}
        onOutlineChange={onOutlineChange}
        onRefresh={handleRefresh}
        onLinkClick={handleLinkClick}
      />
    </FileContentPreview>
  );
}
