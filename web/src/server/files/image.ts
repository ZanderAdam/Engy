import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import DOMPurify from 'dompurify';
import { imageMimeType } from '@/lib/file-types';

const SVG_MIME = 'image/svg+xml';

// JSDOM construction is expensive; build the DOMPurify instance once and reuse
// it across calls (the window is safe to share — sanitize is stateless).
// jsdom's window satisfies DOMPurify's WindowLike at runtime; the cast targets
// exactly the factory's expected parameter type rather than the DOM lib Window.
const svgPurify = DOMPurify(new JSDOM('').window as unknown as Parameters<typeof DOMPurify>[0]);

/**
 * Strip active content (scripts, event handlers) AND external-resource loaders
 * from an SVG string, so a repo SVG can't run code or beacon out when previewed.
 * `feImage` and `image` can load an external href (data exfiltration), so they
 * are forbidden on top of the svg profile's script/handler stripping.
 */
function sanitizeSvg(svgContent: string): string {
  return svgPurify.sanitize(svgContent, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['feImage', 'image'],
  });
}

/**
 * Largest image we will inline as a base64 data URI. base64 inflates bytes by
 * ~33% and the encoded string is held in the tRPC cache and component state, so
 * this stays well below memory-jank territory for doc screenshots.
 */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Read an image file and return it as a `data:` URI suitable for an `<img src>`.
 * `displayPath` is the user-facing path used for the extension/MIME lookup and
 * error messages; `absPath` is the resolved, validated filesystem path to read.
 */
export function readImageAsDataUri(absPath: string, displayPath: string): string {
  const mime = imageMimeType(displayPath);
  if (!mime) {
    throw new Error(`Not a supported image: ${displayPath}`);
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${displayPath}`);
  }
  if (stat.size > MAX_IMAGE_BYTES) {
    const mb = Math.round(stat.size / (1024 * 1024));
    throw new Error(`Image too large to preview (${mb}MB, max 10MB): ${displayPath}`);
  }
  const raw = fs.readFileSync(absPath);
  // SVG files can carry active content (scripts, event handlers). Sanitize
  // before encoding so neither the preview <img> nor a user download carries
  // executable payloads. Non-SVG binary images are encoded as-is.
  const base64 =
    mime === SVG_MIME
      ? Buffer.from(sanitizeSvg(raw.toString('utf8')), 'utf8').toString('base64')
      : raw.toString('base64');
  return `data:${mime};base64,${base64}`;
}
