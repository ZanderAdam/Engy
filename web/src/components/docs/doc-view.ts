import { fileKind, mediaKind } from '@/lib/file-types';

/** How Docs and Code show a file. */
export function fileView(filePath: string): 'media' | 'markdown' | 'text' | 'binary' {
  if (mediaKind(filePath)) return 'media';
  const kind = fileKind(filePath);
  return kind === 'image' ? 'media' : kind;
}
