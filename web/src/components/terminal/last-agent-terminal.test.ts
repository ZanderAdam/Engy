// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { recentAgentTerminals, rememberAgentTerminal } from './last-agent-terminal';

const project = { workspaceSlug: 'ws', projectSlug: 'game' };

describe('last focused agent terminals', () => {
  beforeEach(() => localStorage.clear());

  it('[FR-MODS-280] should list the newest focus first, without repeats', () => {
    rememberAgentTerminal('a', project);
    rememberAgentTerminal('b', project);
    rememberAgentTerminal('a', project);

    expect(recentAgentTerminals(project)).toEqual(['a', 'b']);
  });

  it('should not record a terminal that belongs to no project', () => {
    rememberAgentTerminal('a', { workspaceSlug: 'ws' });

    expect(recentAgentTerminals(project)).toEqual([]);
  });
});
