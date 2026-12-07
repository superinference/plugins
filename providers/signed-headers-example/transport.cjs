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
// as AMI's built-in 'openai-chat' transport kind), so `prepare()`/`parse()` below
// call `ctx.builtins.openaiChatBody`/`openaiChatParse` — the SAME functions AMI's
// own built-in transport uses — instead of re-deriving that shape by hand. If your
// vendor's REQUEST or RESPONSE shape also differs, replace those two calls with
// your own (see custom-wire-format-example for a worked, non-OpenAI-shaped case).
const crypto = require('node:crypto');

function sign(apiKey, timestamp, body) {
  return crypto.createHmac('sha256', apiKey).update(`${timestamp}.${body}`).digest('hex');
}

module.exports = {
  providers: {
    'signed-headers-example': {
      transport: {
        async prepare(req, ctx) {
          const body = JSON.stringify(ctx.builtins.openaiChatBody(req));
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
        parse: (events, ctx) => ctx.builtins.openaiChatParse(events),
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
