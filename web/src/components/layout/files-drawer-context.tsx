'use client';

import { createContext, useContext } from 'react';

export const FilesDrawerContext = createContext<() => void>(() => {});

export function useCloseFilesDrawer(): () => void {
  return useContext(FilesDrawerContext);
}
