'use client';

import path from 'path';
import { useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/lib/trpc';
import { DynamicDocumentEditor } from '@/components/editor/dynamic-document-editor';
import { EngyThreadStore } from '@/components/editor/document-editor';
import { FileContentPreview } from '@/components/editor/file-content-preview';
import { useCloseFilesDrawer } from '@/components/layout/files-drawer-context';
import { FileTree } from '@/components/file-tree';
import { MediaViewer } from '@/components/media/media-viewer';
import { fileKind } from '@/lib/file-types';
import { RiFolderOpenLine } from '@remixicon/react';

export function DirFileTree({
  dirPath,
  selectedFile,
  onSelectFile,
  onRenameFile,
  onDeleteFile,
  onRenameDir,
  onDeleteDir,
  onOpenGallery,
  label,
  headerExtra,
}: {
  dirPath: string;
  selectedFile: string | null;
  onSelectFile: (relPath: string) => void;
  onRenameFile?: (oldPath: string, newPath: string) => void;
  onDeleteFile?: (filePath: string) => void;
  onRenameDir?: (oldSubDir: string, newSubDir: string) => void;
  onDeleteDir?: (subDir: string) => void;
  onOpenGallery?: (subDir: string) => void;
  label?: string;
  headerExtra?: React.ReactNode;
}) {
  const utils = trpc.useUtils();
  const closeFilesDrawer = useCloseFilesDrawer();
  const { data, isLoading, isFetching, error, refetch } = trpc.dir.listFiles.useQuery({ dirPath });

  const writeMutation = trpc.dir.write.useMutation({
    onSuccess: () => utils.dir.listFiles.invalidate({ dirPath }),
  });

  const mkdirMutation = trpc.dir.mkdir.useMutation({
    onSuccess: () => utils.dir.listFiles.invalidate({ dirPath }),
  });

  const deleteFileMutation = trpc.dir.deleteFile.useMutation({
    onSuccess: () => utils.dir.listFiles.invalidate({ dirPath }),
  });

  const deleteDirMutation = trpc.dir.deleteDir.useMutation({
    onSuccess: () => utils.dir.listFiles.invalidate({ dirPath }),
  });

  const renameFileMutation = trpc.dir.renameFile.useMutation({
    onSuccess: () => utils.dir.listFiles.invalidate({ dirPath }),
  });

  const renameDirMutation = trpc.dir.renameDir.useMutation({
    onSuccess: () => utils.dir.listFiles.invalidate({ dirPath }),
  });

  const handleCreateFile = useCallback(
    (relDir: string, fileName: string) => {
      const filePath = relDir ? `${relDir}/${fileName}` : fileName;
      writeMutation.mutate(
        { dirPath, filePath, content: '', createOnly: true },
        {
          onSuccess: () => {
            onSelectFile(filePath);
            closeFilesDrawer();
          },
          onError: (err) => toast.error(err.message),
        },
      );
    },
    [writeMutation, dirPath, onSelectFile, closeFilesDrawer],
  );

  const handleCreateDir = useCallback(
    (subDir: string) => {
      mkdirMutation.mutate({ dirPath, subDir });
    },
    [mkdirMutation, dirPath],
  );

  const handleDeleteFile = useCallback(
    (filePath: string) => {
      deleteFileMutation.mutate(
        { dirPath, filePath },
        {
          onSuccess: () => {
            if (selectedFile === filePath) onSelectFile('');
            onDeleteFile?.(filePath);
          },
        },
      );
    },
    [deleteFileMutation, dirPath, selectedFile, onSelectFile, onDeleteFile],
  );

  const handleDeleteDir = useCallback(
    (subDir: string) => {
      deleteDirMutation.mutate({ dirPath, subDir }, { onSuccess: () => onDeleteDir?.(subDir) });
    },
    [deleteDirMutation, dirPath, onDeleteDir],
  );

  const handleRenameFile = useCallback(
    (oldPath: string, newPath: string) => {
      renameFileMutation.mutate(
        { dirPath, oldPath, newPath },
        {
          onSuccess: () => {
            onRenameFile?.(oldPath, newPath);
            if (selectedFile === oldPath) onSelectFile(newPath);
          },
        },
      );
    },
    [renameFileMutation, dirPath, selectedFile, onSelectFile, onRenameFile],
  );

  const handleRenameDir = useCallback(
    (oldSubDir: string, newSubDir: string) => {
      renameDirMutation.mutate(
        { dirPath, oldSubDir, newSubDir },
        {
          onSuccess: () => {
            onRenameDir?.(oldSubDir, newSubDir);
            if (selectedFile?.startsWith(`${oldSubDir}/`)) {
              onSelectFile(selectedFile.replace(`${oldSubDir}/`, `${newSubDir}/`));
            }
          },
        },
      );
    },
    [renameDirMutation, dirPath, selectedFile, onSelectFile, onRenameDir],
  );

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-10">
        <p className="text-sm text-muted-foreground">Loading...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 px-4 py-10">
        <RiFolderOpenLine className="size-8 text-muted-foreground/50" />
        <p className="text-xs text-muted-foreground text-center">Directory not found</p>
      </div>
    );
  }

  return (
    <FileTree
      files={data?.files ?? []}
      dirs={data?.dirs ?? []}
      selectedFile={selectedFile}
      onSelectFile={onSelectFile}
      onCreateFile={handleCreateFile}
      onCreateDir={handleCreateDir}
      onDeleteFile={handleDeleteFile}
      onDeleteDir={handleDeleteDir}
      onRenameFile={handleRenameFile}
      onRenameDir={handleRenameDir}
      onOpenGallery={
        onOpenGallery &&
        ((subDir) => {
          closeFilesDrawer();
          onOpenGallery(subDir);
        })
      }
      onRefresh={() => refetch()}
      isRefreshing={isFetching}
      label={label || path.basename(dirPath) || dirPath}
      rootAbsPath={dirPath}
      defaultExtension=".md"
      headerExtra={headerExtra}
    />
  );
}

export function DirFileEditor({
  dirPath,
  relPath,
  comments = true,
}: {
  dirPath: string;
  relPath: string;
  comments?: boolean;
}) {
  const utils = trpc.useUtils();
  const absoluteFilePath = path.join(dirPath, relPath);
  const kind = fileKind(relPath);

  const threadStore = useMemo(
    () => (comments && kind === 'markdown' ? new EngyThreadStore(undefined, absoluteFilePath) : undefined),
    [comments, kind, absoluteFilePath],
  );

  const { data, isLoading, error } = trpc.dir.read.useQuery(
    { dirPath, filePath: relPath },
    { enabled: kind === 'markdown' || kind === 'text' },
  );

  const imageQuery = trpc.dir.readImage.useQuery(
    { dirPath, filePath: relPath },
    { enabled: kind === 'image' },
  );

  const writeMutation = trpc.dir.write.useMutation({
    onSuccess: () => utils.dir.read.invalidate({ dirPath, filePath: relPath }),
  });

  const handleSave = useCallback(
    (content: string) => {
      writeMutation.mutate({ dirPath, filePath: relPath, content });
    },
    [writeMutation, dirPath, relPath],
  );

  const fileName = path.basename(relPath);

  if (kind === 'image' && imageQuery.data) {
    return <MediaViewer media={{ dir: dirPath, path: relPath }} src={imageQuery.data.dataUri} />;
  }

  return (
    <FileContentPreview
      kind={kind}
      fileName={fileName}
      image={{ isLoading: imageQuery.isLoading, error: imageQuery.error, dataUri: imageQuery.data?.dataUri }}
      fileLoading={isLoading}
      fileError={error}
      textContent={data?.content ?? ''}
      textKey={absoluteFilePath}
      onSaveText={handleSave}
    >
      <div className="flex h-full flex-col">
        <DynamicDocumentEditor
          key={absoluteFilePath}
          initialMarkdown={data?.content ?? ''}
          onSave={handleSave}
          comments={comments}
          threadStore={threadStore}
          filePath={relPath}
          mentionDirs={[dirPath]}
        />
      </div>
    </FileContentPreview>
  );
}

export function DirEmptyState() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2">
      <RiFolderOpenLine className="size-10 text-muted-foreground/50" />
      <p className="text-sm text-muted-foreground">Select a file to edit</p>
    </div>
  );
}
