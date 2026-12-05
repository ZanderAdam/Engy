import { SCRIPT_CDN_HOSTS } from './html-preview';

const PREACT = 'https://cdn.jsdelivr.net/npm/preact@10.29.8';
const PREACT_JSX_RUNTIME = `${PREACT}/jsx-runtime/dist/jsxRuntime.module.js`;
const PREACT_COMPAT = `${PREACT}/compat/dist/compat.module.js`;

const IMPORT_MAP = JSON.stringify({
  imports: {
    preact: `${PREACT}/dist/preact.module.js`,
    'preact/hooks': `${PREACT}/hooks/dist/hooks.module.js`,
    'preact/jsx-runtime': PREACT_JSX_RUNTIME,
    react: PREACT_COMPAT,
    'react-dom': PREACT_COMPAT,
    'react/jsx-runtime': PREACT_JSX_RUNTIME,
  },
});

const PAGE_STYLE = [
  'body{font-family:system-ui,sans-serif;line-height:1.6;max-width:48rem;margin:2rem auto;padding:0 1rem;color:#1f2328}',
  'table{border-collapse:collapse}th,td{border:1px solid #d0d7de;padding:.25rem .5rem}',
  'pre{background:#f6f8fa;padding:.75rem;overflow:auto}code{font-family:ui-monospace,monospace}',
].join('');

const RENDER = `
import { h as __engyH, render as __engyRender } from 'preact';
const __engyRoot = document.getElementById('mdx-root');
try {
  __engyRender(__engyH(MDXContent, {}), __engyRoot);
} catch (error) {
  __engyRoot.textContent = 'MDX error: ' + error.message;
}`;

const SHOW_LOAD_ERRORS = `window.addEventListener('error', (event) => {
  const root = document.getElementById('mdx-root');
  if (root && root.childNodes.length === 0) {
    root.textContent = 'MDX error: ' + (event.message || 'a module failed to load');
  }
}, true);
window.addEventListener('securitypolicyviolation', (event) => {
  const root = document.getElementById('mdx-root');
  if (root && root.children.length === 0 && event.effectiveDirective.startsWith('script-src')) {
    root.textContent = 'MDX error: blocked ' + event.blockedURI +
      '. Scripts can load only from ${SCRIPT_CDN_HOSTS.join(', ')}.';
  }
});`;

/**
 * Module code can hold `<!--` or `</script` only inside strings, templates, regexes and
 * comments, where `\x3C` still means `<`; a raw one would end or confuse the script tag.
 */
function escapeForScript(code: string): string {
  return code.replace(/<(\/script|!--)/gi, '\\x3C$1');
}

interface MdxCompileError extends Error {
  reason: string;
  line?: number;
  column?: number;
}

function compileErrorMessage(error: unknown): string {
  if (!(error instanceof Error && 'reason' in error)) return String(error);
  const { line, column, reason } = error as MdxCompileError;
  return line ? `${line}:${column}: ${reason}` : reason;
}

/**
 * Compiling only parses; the doc's code runs later in the sandboxed frame, where Preact
 * from the CDN allowlist stands in for React, so it needs no `eval` and no bundled React.
 */
export async function mdxToPreviewHtml(source: string): Promise<string> {
  const [{ compile }, { default: remarkGfm }] = await Promise.all([
    import('@mdx-js/mdx'),
    import('remark-gfm'),
  ]);
  let compiled: string;
  try {
    compiled = String(
      await compile(source, { jsxImportSource: 'preact', remarkPlugins: [remarkGfm] }),
    );
  } catch (error) {
    throw new Error(compileErrorMessage(error), { cause: error });
  }
  return [
    '<!DOCTYPE html><html><head>',
    `<style>${PAGE_STYLE}</style>`,
    `<script type="importmap">${IMPORT_MAP}</script>`,
    `<script>${SHOW_LOAD_ERRORS}</script>`,
    '</head><body><div id="mdx-root"></div>',
    `<script type="module">${escapeForScript(compiled)}${RENDER}</script>`,
    '</body></html>',
  ].join('');
}
