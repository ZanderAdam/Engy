import { atom, read, update } from 'claude-code';
import type { On } from 'claude-code';

const turn = atom({ plugin: 'engy', key: 'turn' } as const, 0);
const gateRuns = atom({ plugin: 'engy', key: 'gateRuns' } as const, {});

const USER_ORIGINS: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk']);

function turnsAgo(ranAt: number, now: number): string {
  const turns = now - ranAt;
  if (turns === 0) return 'this turn';
  if (turns === 1) return '1 turn ago';
  return `${turns} turns ago`;
}

function gateLabel(skill: string): string {
  return skill.split(':').pop() ?? skill;
}

export function registerGateTurns(on: On): void {
  on('prompt.submit', async ($, e, next) => {
    if (USER_ORIGINS.has(e.origin.kind)) {
      await update($, turn, (n) => n + 1);
    }
    return next(e);
  });

  on('skill.prompt', async ($, e, next) => {
    if (e.frontmatter.gate === true) {
      const now = await read($, turn);
      await update($, gateRuns, (runs) => ({ ...runs, [gateLabel(e.skill)]: now }));
    }
    return next(e);
  });

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e);

    const runs = Object.entries(await read($, gateRuns));
    if (runs.length === 0) return next(e);

    const now = await read($, turn);
    const line = runs.map(([gate, ranAt]) => `${gate}: ${turnsAgo(ranAt, now)}`).join(' · ');
    const { Text } = $.ui.resolve(e);

    return <Text dimColor>{line}</Text>;
  });
}
