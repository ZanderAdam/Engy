import { fileKind, mediaKind } from '@/lib/file-types';

type FileView = 'gallery' | 'media' | 'markdown' | 'text' | 'binary';

const ROOT_GALLERY = './';

/** Tab path of a folder that shows as a gallery. The ending slash sets it apart from a file. */
export function galleryTabPath(folder: string): string {
  return folder ? `${folder}/` : ROOT_GALLERY;
}

export function galleryFolder(tabPath: string): string {
  return tabPath === ROOT_GALLERY ? '' : tabPath.replace(/\/+$/, '');
}

export function tabLabel(tabPath: string): string {
  if (tabPath === ROOT_GALLERY) return 'Gallery';
  return tabPath.split('/').filter(Boolean).pop() ?? tabPath;
}

/** How Docs and Code show the path of a tab. */
export function fileView(tabPath: string): FileView {
  if (tabPath.endsWith('/')) return 'gallery';
  if (mediaKind(tabPath)) return 'media';
  const kind = fileKind(tabPath);
  return kind === 'image' ? 'media' : kind;
}
