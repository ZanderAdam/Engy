'use client';

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { useTheme } from 'next-themes';
import { trpc } from '@/lib/trpc';
import { createBridgeListener, postTarget, type BridgeMethods } from './bridge';
import { pasteIntoTerminal, sendToTarget } from './target';
import type { useModTarget } from './use-mod-target';
import type { ModInfo } from './types';

export interface ModProjectContext {
  workspace: { id: number; slug: string; name: string };
  project: { id: number; slug: string; name: string };
}

interface ModBridgeOptions extends ModProjectContext {
  frameRef: RefObject<HTMLIFrameElement | null>;
  url: string;
  mod: ModInfo;
  terminal: ReturnType<typeof useModTarget>;
}

export function useModBridge({
  frameRef,
  url,
  mod,
  workspace,
  project,
  terminal,
}: ModBridgeOptions) {
  const utils = trpc.useUtils();
  const theme = useTheme().resolvedTheme ?? 'dark';
  const origin = new URL(url).origin;
  const { target, resolve, focusTerminal } = terminal;

  const methods: BridgeMethods = {
    context: () => ({
      mod: { id: mod.id, name: mod.name, label: mod.label, scope: mod.scope },
      workspace: { id: workspace.id, slug: workspace.slug, name: workspace.name },
      project: { id: project.id, slug: project.slug, name: project.name },
      theme,
    }),
    'terminal.target': () => resolve().target,
    'terminal.send': ({ text, submit }) =>
      sendToTarget({
        text,
        submit,
        directSubmit: mod.directSubmit,
        resolve,
        reveal: focusTerminal,
        submitText: (sessionId, body) =>
          utils.client.mod.sendToTerminal.mutate({ sessionId, text: body }),
        pasteText: (sessionId, body) => pasteIntoTerminal(sessionId, body, focusTerminal),
      }),
    'files.list': ({ path }) => utils.client.mod.fileList.query({ modId: mod.id, path }),
    'files.read': ({ path }) => utils.client.mod.fileRead.query({ modId: mod.id, path }),
    'files.write': ({ path, base64 }) =>
      utils.client.mod.fileWrite.mutate({ modId: mod.id, path, base64 }),
    'tasks.create': async ({ title, description }) => {
      const task = await utils.client.task.create.mutate({
        projectId: project.id,
        title,
        description,
      });
      return { id: task.id };
    },
  };

  const methodsRef = useRef(methods);
  useEffect(() => {
    methodsRef.current = methods;
  });

  useEffect(() => {
    const listener = createBridgeListener({
      frame: () => frameRef.current?.contentWindow ?? null,
      origin,
      // Reads the newest methods, so the listener stays through re-renders.
      methods: new Proxy({} as BridgeMethods, {
        get: (_, method: keyof BridgeMethods) => methodsRef.current[method],
      }),
    });
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [frameRef, origin]);

  const loadedRef = useRef(false);
  const targetRef = useRef(target);
  const sendTarget = useCallback(
    () => postTarget(frameRef.current?.contentWindow, origin, targetRef.current),
    [frameRef, origin],
  );

  useEffect(() => {
    targetRef.current = target;
    if (loadedRef.current) sendTarget();
  }, [target, sendTarget]);

  const onFrameLoad = useCallback(() => {
    loadedRef.current = true;
    sendTarget();
  }, [sendTarget]);

  return { onFrameLoad };
}
