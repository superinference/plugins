// Code hooks for the 'session-cookie-example' provider (CommonJS). Runs inside AMI
// with its full privileges — AMI only loads this after an explicit, content-hash-
// pinned approval: /accounts plugin trust session-cookie-example
// Any edit to this file (or the manifest) invalidates that approval.
//
// WHY THIS NEEDS CODE, not just a declarative apikey/oauth provider:
// Some vendors authenticate the way a logged-in browser tab does — a session
// cookie set by their own web login, not a Bearer token issued by an API. This
// example models that shape generically: the user pastes a session cookie value
// they already have (e.g. copied from their browser's dev tools after logging in
// to the vendor's site), AMI stores it as the account's credential, and every
// request to the vendor carries it as a `Cookie` header instead of `Authorization`.
//
// This is deliberately NOT built against any real vendor's actual cookie name,
// login endpoint, or session format — see the repo README's compliance disclaimer.
// It teaches the MECHANISM (custom `auth` + a `transport` that reads `ctx.accessToken`
// into a header AMI doesn't send by default), for you to adapt to your own vendor's
// actual session scheme.
// Minimal OpenAI-chat-compatible body builder — see signed-headers-example for the
// commented version; identical here so this bundle stays self-contained to copy.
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

// The cookie's own name is part of the VENDOR's scheme, not AMI's — a real plugin
// hardcodes whatever its vendor actually calls it. Kept as one constant so it is
// obvious where to change it.
const COOKIE_NAME = 'session';

module.exports = {
  providers: {
    'session-cookie-example': {
      auth: {
        kind: 'custom',
        inputHelp: `the session cookie VALUE from a browser login to your vendor (copy just the value, not "${COOKIE_NAME}=...")`,
        // Turns the pasted cookie into the account's stored credential. Nothing to
        // call here — unlike an OAuth code exchange or an API-key format check,
        // a session cookie's validity can only be proven by actually using it.
        async login({ input }) {
          const value = input.trim();
          if (!value || /[\s;]/.test(value)) throw new Error('paste only the cookie VALUE (no whitespace or ";")');
          return { accessToken: value };
          // No `expiresIn`: the vendor doesn't tell us the cookie's lifetime up front
          // (most browser session cookies don't), so AMI treats it as non-expiring
          // until the vendor itself says otherwise with a 401 (see below).
        },
        // Deliberately no `refresh()`. A raw session cookie generally cannot be
        // silently renewed from inside AMI — only the original browser login flow
        // can mint a new one. Omitting `refresh` means a 401 surfaces to the user
        // as "log in again" (ReloginRequired) instead of AMI retrying with the same
        // now-dead cookie. If YOUR vendor's session can be extended with a plain
        // keepalive request, add `refresh(ctx)` here to call it and return the same
        // (or a rotated) cookie value plus a fresh `expiresIn`.
      },
      transport: {
        async prepare(req, ctx) {
          const body = JSON.stringify(buildBody(req));
          return {
            url: `${ctx.baseUrl.replace(/\/+$/, '')}/chat/completions`,
            // Session-based auth: the vendor reads identity from a cookie, not a
            // bearer token, so there is no `authorization` header at all here.
            headers: {
              'content-type': 'application/json',
              accept: 'text/event-stream',
              cookie: `${COOKIE_NAME}=${ctx.accessToken}`,
            },
            body,
          };
        },
        // Same minimal OpenAI-chat-shaped stream parsing as signed-headers-example;
        // translate this to your vendor's real response shape if it differs.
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
            if (d.usage) yield { type: 'usage', inputTokens: d.usage.prompt_tokens || 0, outputTokens: d.usage.completion_tokens || 0 };
          }
          for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
            let input = {};
            try { input = JSON.parse(c.args || '{}'); } catch { /* leave empty */ }
            yield { type: 'tool_call', id: c.id, name: c.name, input };
          }
          yield { type: 'done', stopReason: calls.size ? 'tool_use' : stop };
        },
        // Sharpens the generic 401 message into something actionable for THIS auth
        // shape — plain Bearer-auth classification would just say "unauthorized".
        refineError(info, bodyText) {
          if (info.status === 401) {
            return { ...info, message: `Session cookie rejected or expired — log in again with /accounts login session-cookie-example --key <fresh cookie value>. (${bodyText.slice(0, 200)})` };
          }
          return info;
        },
      },
    },
  },
};
