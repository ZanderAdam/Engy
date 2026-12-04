/**
 * Adds the page's CSP nonce to every `<script>` element. A `srcdoc` iframe inherits
 * the parent page's CSP, so without the nonce its scripts would not run. Parsed, not
 * regex-replaced, so a `"<script"` inside a script's own string is left alone.
 */
export function stampScriptNonce(html: string, nonce: string | undefined): string {
  if (!nonce || typeof DOMParser === 'undefined') return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const script of doc.querySelectorAll('script')) script.setAttribute('nonce', nonce);
  const doctype = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '';
  return doctype + doc.documentElement.outerHTML;
}
