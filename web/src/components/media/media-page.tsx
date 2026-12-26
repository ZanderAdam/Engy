'use client';

import {
  useVirtualNavigate,
  useVirtualPathname,
  useVirtualSearchParams,
} from '@/components/tabs/tab-context';
import { FolderMedia } from './folder-media';

/** The gallery behind a link, for a folder that an agent names. */
export function MediaPage() {
  const pathname = useVirtualPathname();
  const search = useVirtualSearchParams();
  const nav = useVirtualNavigate();
  const dir = search.get('dir') ?? '';
  const file = search.get('file');

  if (!dir) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-center">
        <p className="text-sm text-muted-foreground">
          No folder. Pick &ldquo;View as gallery&rdquo; in the menu of a folder.
        </p>
      </div>
    );
  }

  const showFile = (path: string | null) => {
    const params = new URLSearchParams(search);
    if (path) params.set('file', path);
    else params.delete('file');
    const href = `${pathname}?${params}`;
    if (path && !file) nav.push(href);
    else nav.replace(href);
  };

  return <FolderMedia dir={dir} file={file} onFile={showFile} />;
}
