// Code hooks for the 'signed-headers-example' provider (CommonJS). Runs inside AMI
// with its full privileges — AMI only loads this after an explicit, content-hash-
// pinned approval: /accounts plugin trust signed-headers-example
// Any edit to this file (or the manifest) invalidates that approval.
//
// WHY THIS NEEDS CODE, not just /accounts set <id> headers.<name> <value>:
// A declarative provider can add STATIC headers and set TLS options (tls.caFile,
// tls.rejectUnauthorized, tls.proxy — see /accounts set <id> tls.<key>), but it
// cannot COMPUTE a header from the request. Some vendors (sub2api-style gateways
// included) require a per-request signature instead of a Bearer token — e.g.
// `X-Signature: HMAC-SHA256(timestamp + "." + body, apiKey)` — which only runs
// at request time, over that request's own body. That is exactly what the
// `transport` hook below replaces `prepare()`/`parse()` for.
//
// This example otherwise speaks plain OpenAI-chat JSON (same body/response shape
// as AMI's built-in 'openai-chat' transport kind) so it's a minimal diff to copy
// from. If your vendor's REQUEST or RESPONSE shape also differs, that's the same
// two functions: build whatever body your vendor wants in `prepare()`, and read
// whatever shape it streams back in `parse()`.
const crypto = require('node:crypto');

function sign(apiKey, timestamp, body) {
  return crypto.createHmac('sha256', apiKey).update(`${timestamp}.${body}`).digest('hex');
}

// Minimal OpenAI-chat-compatible body builder (mirrors AMI's own 'openai-chat'
// transport, trimmed to what this example needs). `req` is AMI's neutral
// ChatRequest: { model, system?, messages, tools?, maxTokens?, temperature? }.
function buildBody(req) {
  const messages = [];
  if (req.system) messages.push({ role: 'system', content: req.system });
  for (const m of req.messages) {
    if (typeof m.content === 'string') { messages.push({ role: m.role, content: m.content }); continue; }
    const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const calls = m.content.filter((b) => b.type === 'tool_use');
    if (calls.length || text) {
      messages.push({
        role: m.role,
        content: text || null,
        ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {}),
      });
    }
    for (const b of m.content) if (b.type === 'tool_result') messages.push({ role: 'tool', tool_call_id: b.toolUseId, content: b.content });
  }
  const body = { model: req.model, messages, stream: true };
  if (req.maxTokens) body.max_tokens = req.maxTokens;
  if (req.tools && req.tools.length) {
    body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.inputSchema } }));
  }
  return body;
}

module.exports = {
  providers: {
    'signed-headers-example': {
      transport: {
        async prepare(req, ctx) {
          const body = JSON.stringify(buildBody(req));
          const ts = Date.now().toString();
          return {
            url: `${ctx.baseUrl.replace(/\/+$/, '')}/chat/completions`,
            // No `authorization` header at all — this vendor rejects Bearer tokens
            // and wants the signature instead. ctx.accessToken is the plain api
            // key the user entered via `/accounts login signed-headers-example --key ...`.
            headers: {
              'content-type': 'application/json',
              accept: 'text/event-stream',
              'x-timestamp': ts,
              'x-signature': sign(ctx.accessToken, ts, body),
            },
            body,
          };
        },
        // Response shape here matches plain OpenAI chat-completions chunks, same as
        // the body above — if your vendor's response envelope differs, translate it
        // to AMI's neutral StreamEvent union here instead (text/thinking/tool_call/usage/done).
        async *parse(events) {
          const calls = new Map();
          let stop = 'end_turn';
          for await (const ev of events) {
            if (ev.data === '[DONE]') break;
            let d;
            try { d = JSON.parse(ev.data); } catch { continue; }
            if (d.error) throw new Error((d.error && d.error.message) || 'stream error');
            const choice = (d.choices || [])[0];
            if (choice) {
              const delta = choice.delta || {};
              if (typeof delta.content === 'string' && delta.content) yield { type: 'text', text: delta.content };
              for (const tc of delta.tool_calls || []) {
                const i = tc.index || 0;
                const cur = calls.get(i) || { id: '', name: '', args: '' };
                const fn = tc.function || {};
                if (tc.id) cur.id = tc.id;
                if (fn.name) cur.name = fn.name;
                if (fn.arguments) cur.args += fn.arguments;
                calls.set(i, cur);
              }
              if (typeof choice.finish_reason === 'string') {
                stop = choice.finish_reason === 'tool_calls' ? 'tool_use' : choice.finish_reason === 'length' ? 'max_tokens' : 'end_turn';
              }
            }
            if (d.usage) {
              yield { type: 'usage', inputTokens: d.usage.prompt_tokens || 0, outputTokens: d.usage.completion_tokens || 0 };
            }
          }
          for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
            let input = {};
            try { input = JSON.parse(c.args || '{}'); } catch { /* leave empty */ }
            yield { type: 'tool_call', id: c.id, name: c.name, input };
          }
          yield { type: 'done', stopReason: calls.size ? 'tool_use' : stop };
        },
        // Optional: classify a vendor-specific error shape beyond AMI's generic
        // status-code classifier (e.g. this vendor returns 401 for BOTH a bad
        // signature and an expired key; refine 'auth' into something more specific
        // for the user-facing message).
        refineError(info, bodyText) {
          if (info.status === 401 && /signature/i.test(bodyText)) {
            return { ...info, message: 'Signature rejected — check the system clock (x-timestamp skew) and the stored key.' };
          }
          return info;
        },
      },
    },
  },
};
