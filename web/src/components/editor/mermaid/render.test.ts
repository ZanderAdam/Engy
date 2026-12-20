// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import DOMPurify from 'dompurify';
import { diagramWidth, renderDiagram } from './render';

const svgProto = SVGElement.prototype as unknown as Record<string, unknown>;
svgProto.getBBox = () => ({ x: 0, y: 0, width: 80, height: 20 });
svgProto.getComputedTextLength = () => 80;

describe('renderDiagram', () => {
  it('[FR-EDITOR-330] keeps node labels as plain SVG text that survives sanitizing', async () => {
    const result = await renderDiagram(
      't1',
      'flowchart TD\n  A[Start node] --> B[End node]',
      'default',
    );
    expect(result).toEqual({ svg: expect.any(String) });
    if (!('svg' in result)) return;
    expect(result.svg).not.toContain('foreignObject');
    const host = document.createElement('div');
    host.innerHTML = result.svg;
    const labels = Array.from(host.querySelectorAll('.node text')).map((t) => t.textContent);
    expect(labels).toEqual(['Start node', 'End node']);
  });

  it('strips foreignObject content with the svg profile', () => {
    const out = DOMPurify.sanitize('<svg><foreignObject><div>label</div></foreignObject></svg>', {
      USE_PROFILES: { svg: true, svgFilters: true },
    });
    expect(out).not.toContain('label');
  });
});

describe('diagramWidth', () => {
  it('[FR-QUESTION-180] reads the natural width mermaid sets on the svg', () => {
    expect(diagramWidth('<svg width="100%" style="max-width: 812.5px;">')).toBe(812.5);
  });

  it('[FR-QUESTION-180] ignores a max-width inside the diagram labels', () => {
    expect(diagramWidth('<svg width="300"><text>max-width: 9000px</text></svg>')).toBeUndefined();
  });

  it('[FR-QUESTION-180] returns undefined when the svg has no width', () => {
    expect(diagramWidth('<svg width="100%">')).toBeUndefined();
  });
});
