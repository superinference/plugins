// Unit tests for providers/signed-headers-example/transport.cjs. ctx.builtins.*
// is stubbed the same way as session-cookie-example.test.mjs — see that file's
// header comment for why.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import transportModule from '../../providers/signed-headers-example/transport.cjs';

const provider = transportModule.providers['signed-headers-example'];
const { transport } = provider;

function stubCtx(overrides = {}) {
  return {
    baseUrl: 'https://api.example.com/v1/',
    accessToken: 'api-key-abc',
    builtins: {
      openaiChatBody: (req) => ({ model: req.model, messages: req.messages }),
      openaiChatParse: async function* (events) {
        for await (const ev of events) yield { type: 'text', text: ev.data };
      },
    },
    ...overrides,
  };
}

describe('signed-headers-example transport.prepare', () => {
  it('builds the chat/completions URL from ctx.baseUrl, stripping a trailing slash', async () => {
    const { url } = await transport.prepare({ model: 'm1', messages: [] }, stubCtx());
    assert.equal(url, 'https://api.example.com/v1/chat/completions');
  });

  it('sends x-timestamp and x-signature headers, never an Authorization header', async () => {
    const { headers } = await transport.prepare({ model: 'm1', messages: [] }, stubCtx());
    assert.equal('authorization' in headers, false);
    assert.match(headers['x-timestamp'], /^\d+$/);
    assert.match(headers['x-signature'], /^[0-9a-f]{64}$/);
  });

  it('computes x-signature as HMAC-SHA256(timestamp + "." + body, apiKey) — reproducible and verifiable', async () => {
    const ctx = stubCtx({ accessToken: 'the-key' });
    const req = { model: 'm1', messages: [{ role: 'user', content: 'hi' }] };
    const { headers, body } = await transport.prepare(req, ctx);
    const expected = crypto.createHmac('sha256', 'the-key').update(`${headers['x-timestamp']}.${body}`).digest('hex');
    assert.equal(headers['x-signature'], expected);
  });

  it('a different api key produces a different signature for the same body/timestamp', async () => {
    const req = { model: 'm1', messages: [] };
    const h1 = (await transport.prepare(req, stubCtx({ accessToken: 'key-one' }))).headers;
    const h2 = (await transport.prepare(req, stubCtx({ accessToken: 'key-two' }))).headers;
    assert.notEqual(h1['x-signature'], h2['x-signature']);
  });

  it('delegates the request body to ctx.builtins.openaiChatBody, unchanged', async () => {
    const req = { model: 'm1', messages: [{ role: 'user', content: 'hi' }] };
    const { body } = await transport.prepare(req, stubCtx());
    assert.deepEqual(JSON.parse(body), { model: 'm1', messages: req.messages });
  });
});

describe('signed-headers-example transport.parse', () => {
  it('delegates stream parsing to ctx.builtins.openaiChatParse', async () => {
    async function* events() {
      yield { data: 'chunk-a' };
    }
    const out = [];
    for await (const ev of transport.parse(events(), stubCtx())) out.push(ev);
    assert.deepEqual(out, [{ type: 'text', text: 'chunk-a' }]);
  });
});

describe('signed-headers-example transport.refineError', () => {
  it('sharpens a 401 whose body mentions "signature" into a clock-skew hint', () => {
    const info = transport.refineError({ status: 401, message: 'unauthorized' }, 'Invalid signature provided');
    assert.match(info.message, /Signature rejected/);
    assert.match(info.message, /x-timestamp skew/);
    assert.equal(info.status, 401);
  });

  it('leaves a 401 whose body does not mention "signature" unchanged', () => {
    const info = { status: 401, message: 'unauthorized' };
    assert.deepEqual(transport.refineError(info, 'bad api key'), info);
  });

  it('matches "signature" case-insensitively in the body', () => {
    const info = transport.refineError({ status: 401 }, 'SIGNATURE mismatch');
    assert.match(info.message, /Signature rejected/);
  });

  it('passes a non-401 status through unchanged even if the body mentions signature', () => {
    const info = { status: 500, message: 'server error' };
    assert.deepEqual(transport.refineError(info, 'signature issue'), info);
  });
});
