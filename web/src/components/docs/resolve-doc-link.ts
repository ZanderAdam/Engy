const ABSOLUTE_OR_ANCHOR = /^([a-z][a-z0-9+.-]*:|\/|#|\?)/i;

export function resolveDocLink(currentFile: string, href: string): string | null {
  if (!href || ABSOLUTE_OR_ANCHOR.test(href)) return null;

  const relativePath = href.split(/[?#]/)[0];
  if (!relativePath) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(relativePath);
  } catch {
    return null;
  }

  const segments = currentFile.split('/').slice(0, -1);
  for (const part of decoded.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  return segments.length > 0 ? segments.join('/') : null;
}
