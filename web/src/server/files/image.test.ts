import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readImageAsDataUri } from './image';

describe('readImageAsDataUri', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('non-SVG images', () => {
    it('should return a data URI for a valid PNG file', () => {
      const pngPath = path.join(tmpDir, 'test.png');
      // Minimal valid PNG header bytes
      const pngBytes = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108020000009001', 'hex',
      );
      fs.writeFileSync(pngPath, pngBytes);

      const result = readImageAsDataUri(pngPath, 'test.png');

      expect(result).toMatch(/^data:image\/png;base64,/);
    });

    it('should throw for unsupported extensions', () => {
      const filePath = path.join(tmpDir, 'doc.pdf');
      fs.writeFileSync(filePath, 'pdf content');

      expect(() => readImageAsDataUri(filePath, 'doc.pdf')).toThrow('Not a supported image');
    });

    it('should throw for files exceeding the size limit', () => {
      const largePath = path.join(tmpDir, 'huge.png');
      // Write 11 MB of zeros
      fs.writeFileSync(largePath, Buffer.alloc(11 * 1024 * 1024));

      expect(() => readImageAsDataUri(largePath, 'huge.png')).toThrow('Image too large');
    });
  });

  describe('SVG sanitization', () => {
    it('should strip <script> tags from SVG before encoding', () => {
      const svgPath = path.join(tmpDir, 'malicious.svg');
      const maliciousSvg = `<svg xmlns="http://www.w3.org/2000/svg">
  <circle cx="50" cy="50" r="40" fill="green" />
  <script>alert('xss')</script>
</svg>`;
      fs.writeFileSync(svgPath, maliciousSvg, 'utf8');

      const result = readImageAsDataUri(svgPath, 'malicious.svg');

      expect(result).toMatch(/^data:image\/svg\+xml;base64,/);
      const decoded = Buffer.from(result.split(',')[1], 'base64').toString('utf8');
      expect(decoded).not.toContain('<script>');
      expect(decoded).not.toContain('alert');
      // Safe elements are preserved
      expect(decoded).toContain('<circle');
    });

    it('should strip inline event handlers from SVG elements', () => {
      const svgPath = path.join(tmpDir, 'handlers.svg');
      const svgWithHandlers = `<svg xmlns="http://www.w3.org/2000/svg">
  <rect width="100" height="100" onclick="alert(1)" fill="blue" />
</svg>`;
      fs.writeFileSync(svgPath, svgWithHandlers, 'utf8');

      const result = readImageAsDataUri(svgPath, 'handlers.svg');

      const decoded = Buffer.from(result.split(',')[1], 'base64').toString('utf8');
      expect(decoded).not.toContain('onclick');
      expect(decoded).not.toContain('alert');
      // The rect element itself survives, just without the event handler
      expect(decoded).toContain('rect');
    });

    it('should preserve benign SVG content unchanged', () => {
      const svgPath = path.join(tmpDir, 'clean.svg');
      const cleanSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <circle cx="50" cy="50" r="40" fill="green" />
  <text x="50" y="55" text-anchor="middle">OK</text>
</svg>`;
      fs.writeFileSync(svgPath, cleanSvg, 'utf8');

      const result = readImageAsDataUri(svgPath, 'clean.svg');

      const decoded = Buffer.from(result.split(',')[1], 'base64').toString('utf8');
      expect(decoded).toContain('<circle');
      expect(decoded).toContain('<text');
      expect(decoded).toContain('OK');
    });
  });
});
