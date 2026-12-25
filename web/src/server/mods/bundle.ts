import { createRequire } from 'node:module';
import path from 'node:path';
import { build, type BuildFailure, type Loader, type Message, type Plugin } from 'esbuild';
import type { ModInfo } from './loader';

/** Reads a file below the served folder. Null means there is no file at this path. */
type ModFileReader = (relPath: string) => Promise<Buffer | null>;

const NAMESPACE = 'mod';
const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.json', '.css'];
const INDEX_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx'];
const ENGY_PACKAGES = /^react(-dom)?(\/|$)/;
const requireFromEngy = createRequire(import.meta.url);

function candidatesFor(relPath: string): string[] {
  return [
    relPath,
    ...EXTENSIONS.map((extension) => relPath + extension),
    ...INDEX_EXTENSIONS.map((extension) => path.posix.join(relPath, `index${extension}`)),
  ];
}

function loaderOf(relPath: string): Loader {
  const extension = path.posix.extname(relPath).slice(1);
  switch (extension) {
    case 'ts':
    case 'tsx':
    case 'jsx':
    case 'json':
      return extension;
    default:
      return 'js';
  }
}

/** A CSS import adds a style tag, so a mod needs no second output file. */
function styleModule(css: string): string {
  return [
    `const style = document.createElement('style');`,
    `style.textContent = ${JSON.stringify(css)};`,
    `document.head.append(style);`,
  ].join('\n');
}

function modFilesPlugin(readFile: ModFileReader): Plugin {
  const files = new Map<string, Buffer>();

  async function resolveFile(relPath: string): Promise<string | null> {
    for (const candidate of candidatesFor(relPath)) {
      const content = files.get(candidate) ?? (await readFile(candidate));
      if (content === null) continue;
      files.set(candidate, content);
      return candidate;
    }
    return null;
  }

  const fail = (text: string) => ({ errors: [{ text }] });

  return {
    name: 'engy-mod-files',
    setup(plugin) {
      plugin.onResolve({ filter: /.*/ }, async (args) => {
        const isEntry = args.kind === 'entry-point';
        // Imports inside React's own files resolve the normal way.
        if (!isEntry && args.namespace !== NAMESPACE) return undefined;

        const isRelative = /^\.\.?(\/|$)/.test(args.path);
        if (!isEntry && !isRelative) {
          if (ENGY_PACKAGES.test(args.path) && !args.path.includes('..')) {
            return { path: requireFromEngy.resolve(args.path) };
          }
          return fail(
            `Cannot import "${args.path}". Use a relative file, or a server mod for npm packages.`,
          );
        }

        const relPath = isEntry
          ? args.path
          : path.posix.join(path.posix.dirname(args.importer), args.path);
        if (relPath === '..' || relPath.startsWith('../')) {
          return fail(`Cannot import "${args.path}". It leaves the folder that the mod serves.`);
        }
        const found = await resolveFile(relPath);
        if (found === null) return fail(`Cannot find "${args.path}".`);
        return { path: found, namespace: NAMESPACE };
      });

      plugin.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => {
        const content = files.get(args.path)!.toString('utf-8');
        if (args.path.endsWith('.css')) return { contents: styleModule(content), loader: 'js' };
        return { contents: content, loader: loaderOf(args.path) };
      });
    },
  };
}

function formatError({ text, location }: Message): string {
  if (!location) return text;
  const file = location.file.replace(`${NAMESPACE}:`, '');
  return `${file}:${location.line}:${location.column + 1}: ${text}\n  ${location.lineText}`;
}

function errorScript(message: string): string {
  return `(() => {
  const message = ${JSON.stringify(message)};
  console.error(message);
  const show = () => {
    const box = document.createElement('pre');
    box.textContent = message;
    box.style.cssText = 'white-space:pre-wrap;padding:16px;color:#b00020;background:#fff';
    document.body.prepend(box);
  };
  if (document.body) show();
  else addEventListener('DOMContentLoaded', show);
})();
`;
}

/** Null means there is no file at `relPath`. A build error comes back as a script that shows it. */
export async function bundleModScript(
  mod: ModInfo,
  relPath: string,
  readFile: ModFileReader,
): Promise<string | null> {
  if ((await readFile(relPath)) === null) return null;
  try {
    const result = await build({
      entryPoints: [relPath],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      sourcemap: 'inline',
      tsconfigRaw: {},
      logLevel: 'silent',
      plugins: [modFilesPlugin(readFile)],
    });
    return result.outputFiles[0].text;
  } catch (err) {
    const { errors } = err as BuildFailure;
    if (!errors) throw err;
    return errorScript(
      `Mod "${mod.name}" did not build.\n\n${errors.map(formatError).join('\n\n')}`,
    );
  }
}
