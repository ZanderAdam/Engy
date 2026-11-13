import { describe, expect, it } from 'vitest';
import { milestoneLabel } from './milestone-label';

describe('milestoneLabel', () => {
  it('should prefix the title with the milestone number', () => {
    expect(milestoneLabel({ num: 1, title: 'Launch' })).toBe('M1 Launch');
  });

  it('should keep decimal numbers', () => {
    expect(milestoneLabel({ num: 1.5, title: 'Beta' })).toBe('M1.5 Beta');
  });
});
