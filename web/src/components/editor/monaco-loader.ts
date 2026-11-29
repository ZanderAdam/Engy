import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';

const workerFactories: Record<string, () => Worker> = {
  json: () =>
    new Worker(new URL('monaco-editor/esm/vs/language/json/json.worker.js', import.meta.url)),
  css: () => new Worker(new URL('monaco-editor/esm/vs/language/css/css.worker.js', import.meta.url)),
  scss: () =>
    new Worker(new URL('monaco-editor/esm/vs/language/css/css.worker.js', import.meta.url)),
  less: () =>
    new Worker(new URL('monaco-editor/esm/vs/language/css/css.worker.js', import.meta.url)),
  html: () =>
    new Worker(new URL('monaco-editor/esm/vs/language/html/html.worker.js', import.meta.url)),
  typescript: () =>
    new Worker(new URL('monaco-editor/esm/vs/language/typescript/ts.worker.js', import.meta.url)),
  javascript: () =>
    new Worker(new URL('monaco-editor/esm/vs/language/typescript/ts.worker.js', import.meta.url)),
};

function getMonacoWorker(_moduleId: string, label: string): Worker {
  const create = workerFactories[label];
  if (create) return create();
  return new Worker(new URL('monaco-editor/esm/vs/editor/editor.worker.js', import.meta.url));
}

self.MonacoEnvironment = { getWorker: getMonacoWorker };
loader.config({ monaco });
