import { useEffect, useRef } from 'react';

export function useScrollIntoView<T extends HTMLElement>(trigger: unknown) {
  const ref = useRef<T>(null);

  useEffect(() => {
    if (trigger) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [trigger]);

  return ref;
}
