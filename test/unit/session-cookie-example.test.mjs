// Unit tests for providers/session-cookie-example/transport.cjs. ctx.builtins.*
// is AMI's own engine-provided bridge (common/src/subscription-login/transports/
// openai-chat.ts) — stubbed here with a faithful-enough fake so this repo's own
// test suite stays self-contained (no import from core/ or common/; this repo's
// CI checks out only this repo).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import transportModule from '../../providers/session-cookie-example/transport.cjs';

const provider = transportModule.providers['session-cookie-example'];
const { auth, transport } = provider;

function stubCtx(overrides = {}) {
  return {
    baseUrl: 'https://api.example.com/v1/',
    accessToken: 'cookie-value-123',
    builtins: {
      openaiChatBody: (req) => ({ model: req.model, messages: req.messages }),
      openaiChatParse: async function* (events) {
        for await (const ev of events) yield { type: 'text', text: ev.data };
      },
    },
    ...overrides,
  };
}

describe('session-cookie-example auth.login', () => {
  it('trims the pasted cookie value and returns it as accessToken', async () => {
    const result = await auth.login({ input: '  the-cookie-value  ' });
    assert.deepEqual(result, { accessToken: 'the-cookie-value' });
  });

  it('rejects an empty (or whitespace-only) pasted value', async () => {
    await assert.rejects(() => auth.login({ input: '   ' }), /paste only the cookie VALUE/);
  });

  it('rejects a value containing internal whitespace', async () => {
    await assert.rejects(() => auth.login({ input: 'abc def' }), /paste only the cookie VALUE/);
  });

  it('rejects a value containing a semicolon (e.g. a full "name=value;" cookie line)', async () => {
    await assert.rejects(() => auth.login({ input: 'session=abc;' }), /paste only the cookie VALUE/);
  });

  it('declares no refresh() — a dead session cookie must re-prompt login, not silently retry', () => {
    assert.equal(auth.refresh, undefined);
  });

  it('declares auth.kind as custom with help text naming the cookie', () => {
    assert.equal(auth.kind, 'custom');
    assert.match(auth.inputHelp, /cookie/i);
  });
});

describe('session-cookie-example transport.prepare', () => {
  it('builds the chat/completions URL from ctx.baseUrl, stripping a trailing slash', async () => {
    const { url } = await transport.prepare({ model: 'm1', messages: [] }, stubCtx());
    assert.equal(url, 'https://api.example.com/v1/chat/completions');
  });

  it('sends the access token as a Cookie header, never an Authorization header', async () => {
    const { headers } = await transport.prepare({ model: 'm1', messages: [] }, stubCtx({ accessToken: 'abc123' }));
    assert.equal(headers.cookie, 'session=abc123');
    assert.equal('authorization' in headers, false);
  });

  it('delegates the request body to ctx.builtins.openaiChatBody, unchanged', async () => {
    const req = { model: 'm1', messages: [{ role: 'user', content: 'hi' }] };
    const { body } = await transport.prepare(req, stubCtx());
    assert.deepEqual(JSON.parse(body), { model: 'm1', messages: req.messages });
  });
});

describe('session-cookie-example transport.parse', () => {
  it('delegates stream parsing to ctx.builtins.openaiChatParse', async () => {
    async function* events() {
      yield { data: 'chunk-a' };
      yield { data: 'chunk-b' };
    }
    const out = [];
    for await (const ev of transport.parse(events(), stubCtx())) out.push(ev);
    assert.deepEqual(out, [{ type: 'text', text: 'chunk-a' }, { type: 'text', text: 'chunk-b' }]);
  });
});

describe('session-cookie-example transport.refineError', () => {
  it('sharpens a 401 into an actionable re-login message, echoing the body', () => {
    const info = transport.refineError({ status: 401, message: 'unauthorized' }, 'Cookie expired, please log in again');
    assert.equal(info.status, 401);
    assert.match(info.message, /log in again with \/accounts login session-cookie-example/);
    assert.match(info.message, /Cookie expired, please log in again/);
  });

  it('truncates a very long body to 200 characters in the refined message', () => {
    const longBody = 'x'.repeat(500);
    const info = transport.refineError({ status: 401 }, longBody);
    assert.equal(info.message.includes('x'.repeat(200)), true);
    assert.equal(info.message.includes('x'.repeat(201)), false);
  });

  it('passes a non-401 status through unchanged', () => {
    const info = { status: 500, message: 'server error' };
    assert.deepEqual(transport.refineError(info, 'whatever'), info);
  });
});
