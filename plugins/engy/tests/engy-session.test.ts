import type { On } from 'claude-code';
import { describe, expect, mock, test } from 'claude-code/testing';

const HOOK_URL = 'http://engy.test/hooks/session-1';

function okResponse(text = '{}') {
  return { value: { status: 200, ok: true, headers: {}, text } };
}

function jsonBody(body: string | { readonly base64: string } | undefined): unknown {
  if (typeof body !== 'string')
    throw new Error(`expected a JSON string body, got ${JSON.stringify(body)}`);
  return JSON.parse(body);
}

function engyEnv(on: On, variables: Record<string, string>): string[] {
  const unset: string[] = [];
  mock.env(on, variables);
  on('env.set', ($, e) => {
    unset.push(e.name);
    return { value: {} };
  });
  return unset;
}

describe('Engy session mod', () => {
  test('[FR-TERMINAL-610] forwards Stop to ENGY_HOOK_URL as the raw hook payload', async ($, on) => {
    const posts: { url: string; body: unknown }[] = [];
    engyEnv(on, { ENGY_HOOK_URL: HOOK_URL });
    mock.clock(on);
    on('http.fetch', ($, e) => {
      posts.push({ url: e.url, body: jsonBody(e.init?.body) });
      return okResponse();
    });
    on('classic.Stop', () => ({}));

    await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'done' });

    expect(posts).toHaveLength(1);
    expect(posts[0]?.url).toBe(HOOK_URL);
    expect(posts[0]?.body).toEqual(
      expect.objectContaining({ hook_event_name: 'Stop', last_assistant_message: 'done' }),
    );
  });

  test('[FR-TERMINAL-1340] sends ENGY_MCP_TOKEN as the x-engy-token header on hook POSTs', async ($, on) => {
    const headers: unknown[] = [];
    engyEnv(on, { ENGY_HOOK_URL: HOOK_URL, ENGY_MCP_TOKEN: 'secret-token-0123456789' });
    mock.clock(on);
    on('http.fetch', ($, e) => {
      headers.push(e.init?.headers);
      return okResponse();
    });
    on('classic.Stop', () => ({}));

    await $.classic.Stop({ stop_hook_active: false });

    expect(headers[0]).toEqual(
      expect.objectContaining({ 'x-engy-token': 'secret-token-0123456789' }),
    );
  });

  test('[FR-TERMINAL-630] stays inert without ENGY_HOOK_URL', async ($, on) => {
    let fetched = false;
    engyEnv(on, {});
    mock.clock(on);
    on('http.fetch', () => {
      fetched = true;
      return okResponse();
    });
    on('classic.Stop', () => ({}));

    await $.classic.Stop({ stop_hook_active: false });

    expect(fetched).toBe(false);
  });

  test('[FR-TERMINAL-630] unsets the Engy env so child processes do not inherit it', async ($, on) => {
    const unset = engyEnv(on, { ENGY_HOOK_URL: HOOK_URL, ENGY_MEMORY_CAPTURE: '1' });
    mock.clock(on);
    on('http.fetch', () => okResponse());
    on('classic.Stop', () => ({}));

    await $.classic.Stop({ stop_hook_active: false });

    expect(unset.sort()).toEqual(['ENGY_HOOK_URL', 'ENGY_MEMORY_CAPTURE']);
  });

  test('[FR-TERMINAL-620] lets the event go on when Engy does not answer within 5 seconds', async ($, on) => {
    engyEnv(on, { ENGY_HOOK_URL: HOOK_URL });
    const clock = mock.clock(on);
    on('http.fetch', () => new Promise<never>(() => {}));
    on('classic.Stop', () => ({}));

    const stop = $.classic.Stop({ stop_hook_active: false });
    await clock.advance(5_000);

    await expect(stop).resolves.toEqual({});
  });

  test('[FR-TERMINAL-640] appends the server context to SessionStart', async ($, on) => {
    engyEnv(on, { ENGY_HOOK_URL: HOOK_URL });
    mock.clock(on);
    on('http.fetch', () => okResponse(JSON.stringify({ additionalContext: '## Project: demo' })));
    on('classic.SessionStart', () => ({ additionalContext: ['from settings'] }));

    const result = await $.classic.SessionStart({ source: 'startup' });

    expect(result.additionalContext).toEqual(['from settings', '## Project: demo']);
  });

  test('[FR-TERMINAL-640] leaves SessionStart unchanged when the server reply is not JSON', async ($, on) => {
    engyEnv(on, { ENGY_HOOK_URL: HOOK_URL });
    mock.clock(on);
    on('http.fetch', () => okResponse('<html>'));
    on('classic.SessionStart', () => ({ additionalContext: ['from settings'] }));

    const result = await $.classic.SessionStart({ source: 'startup' });

    expect(result.additionalContext).toEqual(['from settings']);
  });

  test('[FR-MEMORY-300] posts a PreCompact distillation when memory capture is on', async ($, on) => {
    const events: unknown[] = [];
    engyEnv(on, { ENGY_HOOK_URL: HOOK_URL, ENGY_MEMORY_CAPTURE: '1' });
    mock.clock(on);
    on('model.fork', () => ({
      value: {
        isAnswered: true,
        text: '{"memories":[]}',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    }));
    on('http.fetch', ($, e) => {
      events.push(jsonBody(e.init?.body));
      return okResponse();
    });
    on('classic.PreCompact', () => ({}));

    await $.classic.PreCompact({ trigger: 'manual', custom_instructions: null });

    expect(events).toEqual([{ hook_event_name: 'MemoryCapture', distillation: '{"memories":[]}' }]);
  });

  test('[FR-MEMORY-300] skips the PreCompact distillation when memory capture is off', async ($, on) => {
    let forked = false;
    engyEnv(on, { ENGY_HOOK_URL: HOOK_URL });
    mock.clock(on);
    on('model.fork', () => {
      forked = true;
      return { value: { isAnswered: false, reason: 'nothing-to-fork' } };
    });
    on('classic.PreCompact', () => ({}));

    await $.classic.PreCompact({ trigger: 'auto', custom_instructions: null });

    expect(forked).toBe(false);
  });

  function capturePosts(on: On): unknown[] {
    const bodies: unknown[] = [];
    engyEnv(on, { ENGY_HOOK_URL: HOOK_URL });
    mock.clock(on);
    on('http.fetch', ($, e) => {
      bodies.push(jsonBody(e.init?.body));
      return okResponse();
    });
    return bodies;
  }

  test('[FR-TERMINAL-2140] posts TurnStart and TurnComplete with its reason for the main loop', async ($, on) => {
    const bodies = capturePosts(on);
    on('turn.start', () => ({ turnId: 't1' }));
    on('turn.complete', () => ({ text: 'ok' }));

    await $.turn.start({ text: 'hi', turnId: 't1' });
    await $.turn.complete({
      answer: 'ok',
      durationMs: 10,
      isAborted: true,
      turnId: 't1',
      reason: 'aborted',
    });

    expect(bodies).toEqual([
      { hook_event_name: 'TurnStart' },
      { hook_event_name: 'TurnComplete', reason: 'aborted' },
    ]);
  });

  test('[FR-TERMINAL-2140] does not post turn events for a subagent', async ($, on) => {
    const bodies = capturePosts(on);
    on('turn.start', () => ({ turnId: 't2' }));

    await $.turn.start({ text: 'hi', turnId: 't2', agentId: 'sub-1' });

    expect(bodies).toEqual([]);
  });

  test('[FR-TERMINAL-2150] posts PostToolUse without the tool input or result', async ($, on) => {
    const bodies = capturePosts(on);
    on('classic.PostToolUse', () => ({}));

    await $.classic.PostToolUse({
      tool_name: 'Bash',
      tool_input: { command: 'ls' },
      tool_response: 'big output',
      tool_use_id: 'tu-1',
    });

    expect(bodies).toEqual([{ hook_event_name: 'PostToolUse' }]);
  });
  function bashRan(gitOperation: unknown, extra: Record<string, unknown> = {}) {
    return () => ({
      result: { stdout: '', stderr: '', interrupted: false, gitOperation },
      ...extra,
    });
  }

  test('[FR-TERMINAL-2400] posts PrCreated with only the PR number and URL when gh creates a PR', async ($, on) => {
    const bodies = capturePosts(on);
    on(
      'tool.call',
      bashRan({
        pr: { number: 12, url: 'https://github.com/acme/app/pull/12', action: 'created' },
      }),
    );

    await $.tool.call({ tool: 'Bash', command: 'gh pr create --fill' });

    expect(bodies).toEqual([
      { hook_event_name: 'PrCreated', number: 12, url: 'https://github.com/acme/app/pull/12' },
    ]);
  });

  test("[FR-TERMINAL-2400] posts PrCreated for a subagent's Bash call too", async ($, on) => {
    const bodies = capturePosts(on);
    on('tool.call', bashRan({ pr: { number: 3, action: 'created' } }));

    await $.tool.call({ tool: 'Bash', command: 'gh pr create --fill', agentId: 'sub-1' });

    expect(bodies).toEqual([{ hook_event_name: 'PrCreated', number: 3 }]);
  });

  test('[FR-TERMINAL-2400] posts nothing for other PR actions, a no-op create or a failed command', async ($, on) => {
    const bodies = capturePosts(on);
    const results = [
      bashRan({ pr: { number: 12, action: 'merged' } }),
      bashRan({ pr: { number: 12, action: 'created', changed: false } }),
      bashRan({ pr: { number: 12, action: 'created' } }, { isError: true }),
      bashRan(undefined),
    ];
    let call = 0;
    on('tool.call', () => results[call++]!());

    for (let i = 0; i < results.length; i++) {
      await $.tool.call({ tool: 'Bash', command: 'gh pr merge 12' });
    }

    expect(bodies).toEqual([]);
  });
});
