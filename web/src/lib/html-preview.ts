/**
 * Runs inside the preview frame, so it must stay self-contained. `frame-src` blanks the frame
 * on a navigation to any site but the mod host (which refuses this sandboxed frame), and a
 * srcdoc frame resolves `#x` against the Engy page URL,
 * so anchors scroll by hash and absolute links open a new tab. Listens on `window` so the
 * page's own element and document handlers run first and can still take the click.
 */
export function routePreviewLinks(): void {
  window.addEventListener('click', (event) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest('a[href]');
    if (!(link instanceof HTMLAnchorElement)) return;
    const href = (link.getAttribute('href') ?? '').trim();
    if (href.startsWith('#')) {
      event.preventDefault();
      location.hash = href;
    } else if (/^(https?:)?\/\//i.test(href)) {
      event.preventDefault();
      window.open(link.href, '_blank', 'noopener');
    }
  });
}

export const SCRIPT_CDN_HOSTS = ['cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com'];

/**
 * The nonce plus the inherited `'strict-dynamic'` would let a doc load scripts from any
 * host and send data out. A meta policy can only add limits, so placed first it caps the
 * doc to inline code, a few CDNs, and no network or image requests.
 */
const PREVIEW_POLICY = [
  "default-src 'none'",
  `script-src 'unsafe-inline' ${SCRIPT_CDN_HOSTS.map((host) => `https://${host}`).join(' ')}`,
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
].join('; ');

/**
 * A `srcdoc` frame inherits the app CSP, so each `<script>` needs the page nonce to run.
 * Parsed, not regex-replaced, so a `"<script"` inside a script's own string is left alone.
 */
export function preparePreviewHtml(html: string, nonce: string | undefined): string {
  if (!nonce || typeof DOMParser === 'undefined') return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const linkRouter = doc.createElement('script');
  linkRouter.textContent = `(${routePreviewLinks.toString()})();`;
  const policy = doc.createElement('meta');
  policy.setAttribute('http-equiv', 'Content-Security-Policy');
  policy.setAttribute('content', PREVIEW_POLICY);
  doc.head.prepend(policy, linkRouter);
  for (const script of doc.querySelectorAll('script')) script.setAttribute('nonce', nonce);
  const doctype = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '';
  return doctype + doc.documentElement.outerHTML;
}
