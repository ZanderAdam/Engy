import {
  RiFile2Line,
  RiFileTextLine,
  RiImageLine,
  RiVideoLine,
  type RemixiconComponentType,
} from '@remixicon/react';
import { fileKind, mediaKind } from '@/lib/file-types';

export function fileIcon(fileName: string): RemixiconComponentType {
  if (mediaKind(fileName) === 'video') return RiVideoLine;
  const kind = fileKind(fileName);
  if (kind === 'image') return RiImageLine;
  return kind === 'binary' ? RiFile2Line : RiFileTextLine;
}
