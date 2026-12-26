'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  RiAddLine,
  RiDeleteBinLine,
  RiFileAddLine,
  RiFileCopyLine,
  RiFolderAddLine,
  RiGalleryLine,
  RiMore2Line,
  RiPencilLine,
} from '@remixicon/react';
import { toast } from 'sonner';
import { applyDefaultExtension } from '@/components/file-tree-helpers';
import { copyToClipboard } from '@/lib/clipboard';

export function ItemActions({
  type,
  itemPath,
  itemName,
  rootAbsPath,
  onCreateFile,
  onCreateDir,
  onDelete,
  onRename,
  onOpenGallery,
  size = 'sm',
  defaultExtension,
}: {
  type: 'file' | 'dir';
  itemPath: string;
  itemName: string;
  rootAbsPath?: string;
  onCreateFile?: (dirPath: string, fileName: string) => void;
  onCreateDir?: (dirPath: string) => void;
  onDelete?: () => void;
  onRename?: (newName: string) => void;
  onOpenGallery?: (dirPath: string) => void;
  size?: 'sm' | 'xs';
  defaultExtension?: string;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [createMode, setCreateMode] = useState<'file' | 'folder'>('file');
  const [createName, setCreateName] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameName, setRenameName] = useState('');
  const pendingDialogRef = useRef<(() => void) | null>(null);

  function openAfterMenuCloses(open: () => void) {
    pendingDialogRef.current = open;
  }

  const hasCreateActions = type === 'dir' && (!!onCreateFile || !!onCreateDir);

  function handleCreateSubmit() {
    const trimmed = createName.trim();
    if (!trimmed) return;

    if (createMode === 'file') {
      onCreateFile?.(itemPath, applyDefaultExtension(trimmed, defaultExtension));
    } else {
      onCreateDir?.(itemPath ? `${itemPath}/${trimmed}` : trimmed);
    }

    setCreateOpen(false);
    setCreateName('');
  }

  function openCreate(m: 'file' | 'folder') {
    openAfterMenuCloses(() => {
      setCreateMode(m);
      setCreateName('');
      setCreateOpen(true);
    });
  }

  function openRename() {
    openAfterMenuCloses(() => {
      setRenameName(itemName);
      setRenameOpen(true);
    });
  }

  function handleRenameSubmit() {
    const trimmed = renameName.trim();
    if (!trimmed || trimmed === itemName) return;

    const finalName = type === 'file' ? applyDefaultExtension(trimmed, defaultExtension) : trimmed;
    onRename?.(finalName);
    setRenameOpen(false);
  }

  const filePlaceholder = `filename${defaultExtension ?? ''}`;
  const iconSize = size === 'xs' ? 'size-3' : 'size-3.5';
  const btnSize = size === 'xs' ? 'size-5 max-md:-my-2.5 max-md:size-10' : 'size-6 max-md:size-8';

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={`flex items-center justify-center ${btnSize} text-muted-foreground hover:text-foreground transition-colors`}
            title="Actions"
            aria-label={itemName ? `Actions for ${itemName}` : 'Actions'}
            onClick={(e) => e.stopPropagation()}
          >
            {hasCreateActions && !onDelete && !onRename && !onOpenGallery ? (
              <RiAddLine className={iconSize} />
            ) : (
              <RiMore2Line className={iconSize} />
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onClick={(e) => e.stopPropagation()}
          onCloseAutoFocus={() => {
            const openDialog = pendingDialogRef.current;
            if (!openDialog) return;
            pendingDialogRef.current = null;
            openDialog();
          }}
        >
          {type === 'dir' && onOpenGallery && (
            <DropdownMenuItem className="max-md:min-h-10" onClick={() => onOpenGallery(itemPath)}>
              <RiGalleryLine className="size-4" />
              View as gallery
            </DropdownMenuItem>
          )}
          {type === 'dir' && onOpenGallery && (hasCreateActions || onRename || onDelete) && (
            <DropdownMenuSeparator />
          )}
          {type === 'dir' && onCreateFile && (
            <DropdownMenuItem onClick={() => openCreate('file')}>
              <RiFileAddLine className="size-4" />
              New File
            </DropdownMenuItem>
          )}
          {type === 'dir' && onCreateDir && (
            <DropdownMenuItem onClick={() => openCreate('folder')}>
              <RiFolderAddLine className="size-4" />
              New Folder
            </DropdownMenuItem>
          )}
          {hasCreateActions && (onRename || onDelete) && <DropdownMenuSeparator />}
          {onRename && (
            <DropdownMenuItem onClick={openRename}>
              <RiPencilLine className="size-4" />
              Rename
            </DropdownMenuItem>
          )}
          {onDelete && (
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onClick={() => setDeleteOpen(true)}
            >
              <RiDeleteBinLine className="size-4" />
              Delete {type === 'file' ? 'File' : 'Folder'}
            </DropdownMenuItem>
          )}
          {itemPath !== '' && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => {
                  copyToClipboard(itemPath).then((ok) => {
                    if (ok) toast.success('Relative path copied');
                    else toast.error('Copy failed — clipboard unavailable');
                  });
                }}
              >
                <RiFileCopyLine className="size-4" />
                Copy relative path
              </DropdownMenuItem>
              {rootAbsPath && (
                <DropdownMenuItem
                  onClick={() => {
                    copyToClipboard(`${rootAbsPath}/${itemPath}`).then((ok) => {
                      if (ok) toast.success('Full path copied');
                      else toast.error('Copy failed — clipboard unavailable');
                    });
                  }}
                >
                  <RiFileCopyLine className="size-4" />
                  Copy full path
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {hasCreateActions && (
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogContent className="max-w-xs" onClick={(e) => e.stopPropagation()}>
            <DialogHeader>
              <DialogTitle>{createMode === 'file' ? 'New File' : 'New Folder'}</DialogTitle>
            </DialogHeader>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleCreateSubmit();
              }}
            >
              <Input
                autoFocus
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                placeholder={createMode === 'folder' ? 'folder-name' : filePlaceholder}
                className="h-8 text-sm"
              />
              <DialogFooter className="mt-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCreateOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={!createName.trim()}>
                  Create
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {onRename && (
        <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
          <DialogContent className="max-w-xs" onClick={(e) => e.stopPropagation()}>
            <DialogHeader>
              <DialogTitle>Rename {type === 'file' ? 'File' : 'Folder'}</DialogTitle>
            </DialogHeader>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleRenameSubmit();
              }}
            >
              <Input
                autoFocus
                value={renameName}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setRenameName(e.target.value)}
                placeholder={itemName}
                className="h-8 text-sm"
              />
              <DialogFooter className="mt-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setRenameOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={!renameName.trim() || renameName.trim() === itemName}
                >
                  Rename
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {onDelete && (
        <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
          <AlertDialogContent onClick={(e) => e.stopPropagation()}>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete &ldquo;{itemName}&rdquo;?</AlertDialogTitle>
              <AlertDialogDescription>
                {type === 'dir'
                  ? 'This will permanently delete this folder and all its contents.'
                  : 'This will permanently delete this file.'}{' '}
                This action cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={(e) => {
                  e.preventDefault();
                  onDelete();
                  setDeleteOpen(false);
                }}
              >
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
