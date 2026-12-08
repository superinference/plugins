// Unit tests for providers/custom-wire-format-example/transport.cjs — the one
// template with NO ctx.builtins dependency (it reshapes the wire format itself),
// so every branch is exercisable with a plain stub ctx and synthetic req/events.
// Self-contained: no import from core/ or common/ (this repo's own CI checks out
// only this repo).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import transportModule from '../../providers/custom-wire-format-example/transport.cjs';

const provider = transportModule.providers['custom-wire-format-example'];
const { prepare, parse } = provider.transport;
const quotaParser = provider.quota.parser;

function stubCtx(overrides = {}) {
  return { baseUrl: 'https://api.example.com/v2/', accessToken: 'tok-123', ...overrides };
}

async function collect(asyncIterable) {
  const out = [];
  for await (const ev of asyncIterable) out.push(ev);
  return out;
}

describe('custom-wire-format-example transport.prepare', () => {
  it('builds the URL from ctx.baseUrl, stripping a trailing slash', async () => {
    const { url } = await prepare({ model: 'm1', messages: [] }, stubCtx());
    assert.equal(url, 'https://api.example.com/v2/generate');
  });

  it('sets a Bearer authorization header from ctx.accessToken', async () => {
    const { headers } = await prepare({ model: 'm1', messages: [] }, stubCtx({ accessToken: 'secret-key' }));
    assert.equal(headers.authorization, 'Bearer secret-key');
    assert.equal(headers.accept, 'text/event-stream');
    assert.equal(headers['content-type'], 'application/json');
  });

  it('puts a system message first in input[], before the conversation messages', async () => {
    const { body } = await prepare(
      { model: 'm1', system: 'be nice', messages: [{ role: 'user', content: 'hi' }] },
      stubCtx(),
    );
    const parsed = JSON.parse(body);
    assert.deepEqual(parsed.input[0], { role: 'system', text: 'be nice' });
    assert.deepEqual(parsed.input[1], { role: 'user', text: 'hi' });
  });

  it('omits the system entry entirely when no system prompt is given', async () => {
    const { body } = await prepare({ model: 'm1', messages: [{ role: 'user', content: 'hi' }] }, stubCtx());
    const parsed = JSON.parse(body);
    assert.equal(parsed.input.length, 1);
    assert.equal(parsed.input[0].role, 'user');
  });

  it('flattens string message content directly into one input item', async () => {
    const { body } = await prepare({ model: 'm1', messages: [{ role: 'assistant', content: 'plain text' }] }, stubCtx());
    const parsed = JSON.parse(body);
    assert.deepEqual(parsed.input, [{ role: 'assistant', text: 'plain text' }]);
  });

  it('joins multiple text content blocks and drops non-text blocks with no text', async () => {
    const { body } = await prepare(
      {
        model: 'm1',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }],
      },
      stubCtx(),
    );
    const parsed = JSON.parse(body);
    assert.deepEqual(parsed.input, [{ role: 'user', text: 'ab' }]);
  });

  it('does not emit a text input item when the joined text block content is empty', async () => {
    const { body } = await prepare(
      { model: 'm1', messages: [{ role: 'user', content: [{ type: 'image', url: 'x' }] }] },
      stubCtx(),
    );
    const parsed = JSON.parse(body);
    assert.deepEqual(parsed.input, []);
  });

  it('emits one tool-role input item per tool_result content block, carrying call_id', async () => {
    const { body } = await prepare(
      {
        model: 'm1',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'here' },
              { type: 'tool_result', toolUseId: 'call-1', content: 'result text' },
            ],
          },
        ],
      },
      stubCtx(),
    );
    const parsed = JSON.parse(body);
    assert.deepEqual(parsed.input, [
      { role: 'user', text: 'here' },
      { role: 'tool', text: 'result text', call_id: 'call-1' },
    ]);
  });

  it('maps maxTokens to max_len only when provided', async () => {
    const withMax = JSON.parse((await prepare({ model: 'm1', maxTokens: 500, messages: [] }, stubCtx())).body);
    const withoutMax = JSON.parse((await prepare({ model: 'm1', messages: [] }, stubCtx())).body);
    assert.equal(withMax.max_len, 500);
    assert.equal('max_len' in withoutMax, false);
  });

  it('maps tools[] to {name, args_schema} only when tools is non-empty', async () => {
    const withTools = JSON.parse(
      (await prepare(
        { model: 'm1', messages: [], tools: [{ name: 'search', inputSchema: { type: 'object' } }] },
        stubCtx(),
      )).body,
    );
    const noTools = JSON.parse((await prepare({ model: 'm1', messages: [], tools: [] }, stubCtx())).body);
    assert.deepEqual(withTools.tools, [{ name: 'search', args_schema: { type: 'object' } }]);
    assert.equal('tools' in noTools, false);
  });

  it('always streams and carries the model through', async () => {
    const body = JSON.parse((await prepare({ model: 'exotic-model', messages: [] }, stubCtx())).body);
    assert.equal(body.model, 'exotic-model');
    assert.equal(body.stream, true);
  });
});

describe('custom-wire-format-example transport.parse', () => {
  async function* events(...dataLines) {
    for (const data of dataLines) yield { data: typeof data === 'string' ? data : JSON.stringify(data) };
  }

  it('yields a text event for each delta chunk', async () => {
    const out = await collect(parse(events({ delta: 'hel' }, { delta: 'lo' })));
    assert.deepEqual(out.filter((e) => e.type === 'text'), [
      { type: 'text', text: 'hel' },
      { type: 'text', text: 'lo' },
    ]);
  });

  it('ignores an event whose delta is present but not a non-empty string', async () => {
    const out = await collect(parse(events({ delta: '' }, { delta: 42 })));
    assert.equal(out.filter((e) => e.type === 'text').length, 0);
  });

  it('yields a complete tool_call event (not incremental) and ends with stop_reason tool_use', async () => {
    const out = await collect(parse(events({ tool: { call_id: 'c1', name: 'search', args: { q: 'x' } } }, { done: true })));
    assert.deepEqual(out[0], { type: 'tool_call', id: 'c1', name: 'search', input: { q: 'x' } });
    assert.deepEqual(out.at(-1), { type: 'done', stopReason: 'tool_use' });
  });

  it('defaults a tool event missing call_id/name/args to empty values', async () => {
    const out = await collect(parse(events({ tool: {} })));
    assert.deepEqual(out[0], { type: 'tool_call', id: '', name: '', input: {} });
  });

  it('yields a usage event only when done carries tokens_in or tokens_out', async () => {
    const withUsage = await collect(parse(events({ done: true, tokens_in: 5, tokens_out: 7 })));
    const withoutUsage = await collect(parse(events({ done: true })));
    assert.deepEqual(withUsage.find((e) => e.type === 'usage'), { type: 'usage', inputTokens: 5, outputTokens: 7 });
    assert.equal(withoutUsage.some((e) => e.type === 'usage'), false);
  });

  it('defaults a missing tokens_in to 0 when only tokens_out is a number', async () => {
    const out = await collect(parse(events({ done: true, tokens_out: 9 })));
    assert.deepEqual(out.find((e) => e.type === 'usage'), { type: 'usage', inputTokens: 0, outputTokens: 9 });
  });

  it('defaults a missing tokens_out to 0 when only tokens_in is a number', async () => {
    const out = await collect(parse(events({ done: true, tokens_in: 3 })));
    assert.deepEqual(out.find((e) => e.type === 'usage'), { type: 'usage', inputTokens: 3, outputTokens: 0 });
  });

  it('maps finish:"length" to stopReason max_tokens', async () => {
    const out = await collect(parse(events({ done: true, finish: 'length' })));
    assert.deepEqual(out.at(-1), { type: 'done', stopReason: 'max_tokens' });
  });

  it('maps finish:"tool" to stopReason tool_use', async () => {
    const out = await collect(parse(events({ done: true, finish: 'tool' })));
    assert.deepEqual(out.at(-1), { type: 'done', stopReason: 'tool_use' });
  });

  it('defaults an unrecognized/absent finish to stopReason end_turn', async () => {
    const out = await collect(parse(events({ done: true, finish: 'whatever' })));
    assert.deepEqual(out.at(-1), { type: 'done', stopReason: 'end_turn' });
  });

  it('a tool call earlier in the stream wins over a later plain end_turn done', async () => {
    const out = await collect(parse(events({ tool: { call_id: 'c1', name: 'x', args: {} } }, { done: true })));
    assert.deepEqual(out.at(-1), { type: 'done', stopReason: 'tool_use' });
  });

  it('throws when an event carries an error envelope', async () => {
    await assert.rejects(
      () => collect(parse(events({ error: { message: 'boom' } }))),
      /boom/,
    );
  });

  it('throws a generic message when the error envelope has no message', async () => {
    await assert.rejects(
      () => collect(parse(events({ error: {} }))),
      /stream error/,
    );
  });

  it('silently skips an event whose data is not valid JSON', async () => {
    const out = await collect(parse(events('not json', { delta: 'ok' })));
    assert.deepEqual(out.filter((e) => e.type === 'text'), [{ type: 'text', text: 'ok' }]);
  });

  it('always terminates with exactly one done event, even on an empty stream', async () => {
    const out = await collect(parse(events()));
    assert.deepEqual(out, [{ type: 'done', stopReason: 'end_turn' }]);
  });
});

describe('custom-wire-format-example quota.parser', () => {
  it('inverts a remaining-percentage balance into usedPercent', () => {
    const snapshot = quotaParser({ balance_pct_remaining: 30, plan_name: 'pro' });
    assert.deepEqual(snapshot, { plan: 'pro', windows: [{ name: 'balance', usedPercent: 70, resetsAt: undefined }] });
  });

  it('clamps usedPercent into [0, 100] for an out-of-range remaining value', () => {
    const over = quotaParser({ balance_pct_remaining: 150 });
    const under = quotaParser({ balance_pct_remaining: -50 });
    assert.equal(over.windows[0].usedPercent, 0);
    assert.equal(under.windows[0].usedPercent, 100);
  });

  it('parses resets_at into an epoch ms timestamp when present and valid', () => {
    const snapshot = quotaParser({ balance_pct_remaining: 10, resets_at: '2026-01-01T00:00:00Z' });
    assert.equal(snapshot.windows[0].resetsAt, Date.parse('2026-01-01T00:00:00Z'));
  });

  it('leaves resetsAt undefined when resets_at is missing or unparseable', () => {
    const missing = quotaParser({ balance_pct_remaining: 10 });
    const bad = quotaParser({ balance_pct_remaining: 10, resets_at: 'not-a-date' });
    assert.equal(missing.windows[0].resetsAt, undefined);
    assert.equal(bad.windows[0].resetsAt, undefined);
  });

  it('reports no windows at all when balance_pct_remaining is not a number', () => {
    const snapshot = quotaParser({ plan_name: 'free' });
    assert.deepEqual(snapshot, { plan: 'free', windows: [] });
  });

  it('leaves plan undefined when the vendor reports no plan_name', () => {
    const snapshot = quotaParser({ balance_pct_remaining: 50 });
    assert.equal(snapshot.plan, undefined);
  });
});
