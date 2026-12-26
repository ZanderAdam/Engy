import type { Size } from './viewport';

const FALLBACK_WIDTH = 1024;

/** An SVG can have no size of its own: then it is laid out 1024 wide by its ratio. */
export function imageSize(image: HTMLImageElement): Size {
  if (image.naturalWidth && image.naturalHeight) {
    return { width: image.naturalWidth, height: image.naturalHeight };
  }
  const attached = image.isConnected;
  if (!attached) document.body.append(image);
  image.style.width = `${FALLBACK_WIDTH}px`;
  image.style.height = 'auto';
  const height = image.offsetHeight || FALLBACK_WIDTH;
  if (!attached) image.remove();
  return { width: FALLBACK_WIDTH, height };
}
