import type { On } from 'claude-code';
import { describe, expect, test } from 'claude-code/testing';
import type { Engine } from 'claude-code/testing';

const BAND_PROPS = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 5,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 5 },
  view: {},
} as const;

const BAND = {
  plugin: 'engy',
  component: 'AbovePrompt',
  surface: 'terminal',
  props: BAND_PROPS,
} as const;

function stubCore(on: On) {
  on('prompt.submit', (_, e) => ({ text: e.text }));
  on('skill.prompt', (_, e) => ({ text: e.text }));
}

function submit($: Engine, turnId?: string) {
  return $.prompt.submit({ text: 'go', wait: false, origin: { kind: 'composer' }, turnId });
}

function runSkill($: Engine, skill: string, isGate: boolean) {
  return $.skill.prompt({
    skill,
    text: '',
    frontmatter: isGate ? { gate: true } : {},
    source: 'plugin',
  });
}

async function bandText($: Engine, hasSurvey = false): Promise<string | undefined> {
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND_PROPS, hasSurvey } });
  const text = (await ui.find({ type: 'Text' }))?.text;
  await ui.unmount();
  return text;
}

describe('Gate turns', () => {
  test('[FR-TERMINAL-2250] counts the user turns since each gate skill ran', async ($, on) => {
    stubCore(on);

    await submit($);
    await runSkill($, 'engy:review', true);
    expect(await bandText($)).toBe('review: this turn');

    await submit($);
    await runSkill($, 'ui-test', true);
    expect(await bandText($)).toBe('review: 1 turn ago · ui-test: this turn');

    await submit($);
    await submit($);
    expect(await bandText($)).toBe('review: 3 turns ago · ui-test: 2 turns ago');
  });

  test('[FR-TERMINAL-2250] counts a prompt typed while a turn runs', async ($, on) => {
    stubCore(on);

    await submit($);
    await runSkill($, 'engy:review', true);
    await submit($, 'turn-1');
    expect(await bandText($)).toBe('review: 1 turn ago');
  });

  test('[FR-TERMINAL-2250] keeps one entry per gate name', async ($, on) => {
    stubCore(on);

    await submit($);
    await runSkill($, 'engy:review', true);
    await submit($);
    await runSkill($, 'review', true);
    expect(await bandText($)).toBe('review: this turn');
  });

  test('[FR-TERMINAL-2250] does not count a prompt the user did not send', async ($, on) => {
    stubCore(on);

    await submit($);
    await runSkill($, 'engy:review', true);
    await $.prompt.submit({
      text: 'task done',
      wait: false,
      isMeta: true,
      origin: { kind: 'task-notification' },
    });
    expect(await bandText($)).toBe('review: this turn');
  });

  test('[FR-TERMINAL-2260] shows no row until a gate skill has run', async ($, on) => {
    stubCore(on);

    await submit($);
    await runSkill($, 'engy:plan', false);
    expect(await bandText($)).toBeUndefined();
  });

  test('[FR-TERMINAL-2260] gives the row up while a survey shows', async ($, on) => {
    stubCore(on);

    await submit($);
    await runSkill($, 'engy:review', true);
    expect(await bandText($, true)).toBeUndefined();
  });
});
