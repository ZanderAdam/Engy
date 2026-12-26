'use client';

import { mediaDocumentPrefix } from '@/lib/media';
import { trpc } from '@/lib/trpc';
import { galleryBadges } from './gallery-badges';
import { useMediaComments } from './use-media-comments';
import { useMarksRefresh } from './use-media-marks';

export function useMediaList(dir: string, { recursive = true } = {}) {
  return trpc.media.list.useQuery({ dir, recursive }, { enabled: !!dir });
}

/** Comments of the whole folder, and which files have open comments or drawings. */
export function useGalleryFeedback(dir: string) {
  const prefix = mediaDocumentPrefix(dir);
  const comments = useMediaComments({ documentPath: prefix, prefix: true });

  useMarksRefresh();
  const { data: marks } = trpc.media.marks.useQuery({ documentPath: prefix, prefix: true });
  return { comments, ...galleryBadges(comments.threads, marks ?? []) };
}
