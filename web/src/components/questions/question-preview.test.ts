import { describe, it, expect } from 'vitest';
import { previewOptionFor } from './question-preview';

const options = [
  { label: 'Plain' },
  { label: 'Compact', preview: '## Compact' },
  { label: 'Table', preview: '## Table' },
];

describe('question preview', () => {
  describe('previewOptionFor', () => {
    it('[FR-QUESTION-160] should show the first option with a preview before any choice', () => {
      expect(previewOptionFor(options, '', false)?.label).toBe('Compact');
    });

    it('[FR-QUESTION-160] should show the chosen option preview', () => {
      expect(previewOptionFor(options, 'Table', false)?.label).toBe('Table');
    });

    it('[FR-QUESTION-160] should show the last chosen preview in a multi select', () => {
      expect(previewOptionFor(options, 'Table, Compact', true)?.label).toBe('Compact');
    });

    it('[FR-QUESTION-160] should show no preview for a typed answer', () => {
      expect(previewOptionFor(options, 'my own idea', false)).toBeUndefined();
    });

    it('[FR-QUESTION-160] should show nothing when no option has a preview', () => {
      expect(previewOptionFor([{ label: 'Plain' }], 'Plain', false)).toBeUndefined();
    });
  });
});
