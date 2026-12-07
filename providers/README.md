# Writing a provider plugin

This is the full reference for the `accounts` contribution point: everything a
`providers/` plugin can configure, with or without code, and how AMI schedules
requests across multiple accounts once you have more than one. It exists because
"can I really customize this as much as a dedicated API gateway (e.g. sub2api) lets
me" comes up a lot — the short answer is: for the parts that matter to a coding-agent
client (not a resold-quota SaaS), yes, and this page is the how.

If you just want a vendor that speaks plain OpenAI chat completions and an API key,
skip straight to [`example-openai-compat/`](../providers/example-openai-compat/) —
you need none of this page. Come back here when that's not enough.

## The two ways to add a provider

| | No code (declarative) | Code (`entry`) |
|---|---|---|
| What it is | A JSON `settings` block on the manifest, or `/accounts set <id> <key> <value>` at runtime | A CommonJS file your manifest points `accounts.entry` at |
| Covers | Base URL + fallbacks, static headers, extra body fields, model mapping, TLS (CA/proxy/min version/cert verification), retries, quota endpoint, per-account proxy/concurrency/priority | Computed/signed headers, a genuinely different request or response JSON shape, a non-Bearer auth scheme, custom OAuth-like login/refresh, a custom quota parser |
| Trust gate | None — validated data, loads immediately | **Yes** — `/accounts plugin trust <id>`, sha256-pinned to the manifest + entry file; any edit revokes it. Code runs in-process with AMI's own privileges |
| Template | [`example-openai-compat/`](../providers/example-openai-compat/) | [`signed-headers-example/`](../providers/signed-headers-example/), [`session-cookie-example/`](../providers/session-cookie-example/), [`custom-wire-format-example/`](../providers/custom-wire-format-example/) |

Most "I need to customize the request" asks turn out to be declarative. Read the next
section before reaching for code.

## Customization axes, one by one

Every one of these is **generic** — AMI's framework supports it for any provider —
and every template plugin in this repo targets a fictional `api.example.com`, never
a real vendor's actual scheme. See the [disclaimer](../README.md) before adapting one
to a real vendor.

| Axis | No-code? | How | Template |
|---|---|---|---|
| **Static headers** | Yes | `settings.headers.<name>` / `/accounts set <id> headers.<name> <value>` | [`example-openai-compat/`](../providers/example-openai-compat/) |
| **Computed/signed headers** (a value derived from the request, e.g. an HMAC over the body) | No | `transport.prepare()` builds the header at request time | [`signed-headers-example/`](../providers/signed-headers-example/) |
| **Sessions / cookies** (auth via a cookie set by a web login, not a Bearer token) | No | `auth: { kind: 'custom', login, refresh? }` stores the cookie; `transport.prepare()` sends it as `Cookie:` | [`session-cookie-example/`](../providers/session-cookie-example/) |
| **TLS** (custom CA, min version, certificate verification) | Yes | `settings.tls.{caFile,minVersion,rejectUnauthorized}` / `/accounts set <id> tls.<key> <value>` | settings table below |
| **Forward proxy** (one proxy for a provider, or a different one per account) | Yes | `settings.tls.proxy` (provider-wide) or `/accounts tune <account> proxy` (per account) | settings table below |
| **Client identity** (the `User-Agent` AMI sends) | Yes | `settings.userAgent` / `/accounts set <id> userAgent <value>` — **not** spoofing another client's identity or TLS fingerprint, which this repo does not provide (see the disclaimer) | settings table below |
| **Request/response wire format** (a shape none of the four shipped kinds speak) | No | a full custom `transport: { prepare, parse }` | [`custom-wire-format-example/`](../providers/custom-wire-format-example/) (a genuinely different request/delta/quota shape); [`signed-headers-example/`](../providers/signed-headers-example/) shows the same hook but keeps the body/response format identical to `openai-chat` |
| **Multiple accounts** (rotation, priority, concurrency caps, cooldowns) | Yes | `/accounts tune` + just adding more accounts — see the scheduler section below | — (built into every provider automatically) |

## Declarative settings reference

Set any of these on the manifest's `accounts.providers[].settings` block, or at
runtime with `/accounts set <provider> <key> <value>` (dotted keys for the map-valued
ones below). All are optional.

| Key | What it does |
|---|---|
| `baseUrl` | The vendor's API root. |
| `fallbackBaseUrls` | Tried in order, after `baseUrl`, when a request hits `rate_limit`/`overloaded`/`server` — e.g. a secondary region or mirror. |
| `headers.<name>` | A static outgoing header. Cannot override `authorization` (see the code path if your vendor doesn't use Bearer auth). |
| `extraBody.<field>` | A field merged into the outgoing JSON body last — the escape hatch for a vendor-specific top-level field this contract has no dedicated setting for. |
| `modelMap.<requested-id>` | Rewrites a model id before it's sent upstream (the client asks for `gpt-4`, the vendor gets `gpt-4-turbo-2026`, say). |
| `userAgent` | Overrides AMI's default `User-Agent`. |
| `tls.caFile` | Extra trusted CA bundle (PEM path) — a private/corporate CA. |
| `tls.minVersion` | `TLSv1.2` or `TLSv1.3`. |
| `tls.rejectUnauthorized` | `false` disables certificate verification (self-signed test endpoints only). |
| `tls.proxy` | A provider-wide `http://host:port` forward proxy (CONNECT-tunneled for `https`). |
| `maxRetries` | Extra attempts across accounts/base URLs on a retryable error (default 2). |
| `extra.maxConcurrency` | A provider-wide concurrency cap applied to every account of this provider that doesn't set its own (see `/accounts tune` below). |
| `quotaUrl` | Overrides the built-in usage/quota endpoint (`/accounts usage`). |
| `betas` | `anthropic-beta` tokens, for the `anthropic-messages` transport. |

These are read back by `/accounts config <provider>` and can be cleared with `off`
(scalars) or by key (`headers.<name> off`).

### Per-account tuning (`/accounts tune`)

The settings above apply to every account of a provider. Three more knobs apply to
**one account** — this is what lets you run several accounts of the same provider
side by side with different behavior, the way sub2api's per-account `proxy_key`,
`concurrency` and `priority` fields do:

```
/accounts tune <account> proxy <http(s)-url|off>        # this account's own forward proxy
/accounts tune <account> concurrency <1-9999|off>        # this account's own concurrency cap (overrides the provider-wide one)
/accounts tune <account> priority <0-9999|off>            # scheduling weight — see below
```

## The scheduler: how multiple accounts of one provider behave

Add a second (third, fourth…) account for the same provider and AMI schedules
across all of them automatically — no code, no extra config beyond what's above.
This is the part of a gateway like sub2api that users actually feel day to day, so
it's worth knowing exactly what happens:

- **Round-robin, with sticky conversations.** A fresh conversation picks the next
  ready account in rotation; the *same* conversation keeps using that account for
  its later turns (so provider-side prompt caches stay warm), even as other,
  unrelated conversations keep rotating.
- **Per-account concurrency slots.** If an account has a `concurrency` cap (tuned or
  inherited from `extra.maxConcurrency`) and it's at capacity, a new request
  **waits** for a free slot on some ready account rather than failing outright.
- **Cooldown on rate limits and overload.** A `429`/`503`/5xx response (or a vendor
  error AMI classifies as `rate_limit`/`overloaded`/`server`) puts that account on a
  cooldown timer (from the response's `Retry-After` when present) and the request
  fails over to the next ready account in the same attempt. A `400`-class error does
  **not** fail over — it's almost always something about the request itself, not the
  account, and retrying it elsewhere just burns another account's quota on the same
  broken request.
- **401 → forced token refresh → one retry**, before the account is given up on.
- **Priority.** `/accounts tune <account> priority <n>` — among *ready* accounts
  (not cooling down, not at their concurrency cap), the highest-priority tier is
  tried first; accounts tied on that value round-robin/sticky among themselves same
  as if nobody had set a priority (the default is 0, so this is purely opt-in). Use
  it to express "prefer my paid account, fall back to the free one" or "drain this
  pool before that one."

What's *not* built, by design, because it's SaaS-gateway territory rather than a
coding-agent client's: multi-factor load scoring (ttft, error-rate, quota-headroom
weighted together), proxy pools / per-request IP rotation, and billing/usage ledgers.
Priority plus per-account concurrency covers the common cases without that machinery.

## The code path: `entry`

When a vendor genuinely needs code — a per-request computed/signed header instead of
`Authorization: Bearer`, a different request or response JSON shape, a non-standard
auth flow — point your manifest at a CommonJS file:

```jsonc
// .ami-plugin/plugin.json
{
  "accounts": {
    "apiVersion": 1,
    "providers": [{ "id": "acme", "label": "Acme", "transport": "openai-chat", "auth": "apikey", "settings": { "baseUrl": "..." }, "models": [...] }],
    "entry": "transport.cjs"
  }
}
```

```js
// transport.cjs
module.exports = {
  providers: {
    acme: {
      transport: {
        async prepare(req, ctx) { /* return { url, headers, body } */ },
        async *parse(events, ctx) { /* yield AMI's neutral StreamEvents */ },
        refineError(info, bodyText) { /* optional: sharpen a vendor-specific error */ },
      },
      // optional, independent of transport:
      adaptRequest(req, settings) { /* mutate the neutral ChatRequest before prepare() sees it */ },
      resolveAccount(account, settings) { /* per-account endpoint/transport override */ },
      quota: { parser(body) { /* -> QuotaSnapshot */ } },
    },
  },
};
```

`ctx` (passed to `prepare`/`parse`) carries `account`, `accessToken` (the stored key
or OAuth token, plain), `baseUrl`, `settings`, an `http()` that already applies this
account's TLS/proxy settings, and `builtins` — AMI's own built-in wire-format
shaping, exposed so you don't re-derive it by hand:

- `ctx.builtins.openaiChatBody(req)` — builds an OpenAI chat-completions request
  body from AMI's neutral `ChatRequest`. Use this when your vendor's *request* shape
  already IS `openai-chat` and only auth/headers/URL differ (`signed-headers-example`,
  `session-cookie-example` both do this instead of hand-rolling the same body).
- `ctx.builtins.openaiChatParse(events)` — parses an OpenAI chat-completions SSE
  stream into AMI's neutral `StreamEvent` union. Same deal for the *response* shape.

If your vendor's shape genuinely differs in either direction, write your own —
`custom-wire-format-example` is the worked version of that. See
[`signed-headers-example/transport.cjs`](../providers/signed-headers-example/transport.cjs)
for a complete, tested worked example (HMAC-signed headers replacing Bearer auth —
the same shape most request-signing gateways need), and
[`common/src/subscription-login/PLUGINS.md`](https://github.com/superinference/ui/blob/main/common/src/subscription-login/PLUGINS.md)
in the `ami-ui` repo for the exhaustive hook-by-hook contract (types, every hook,
the `auth: 'custom'` login/refresh shape for a non-apikey/non-OAuth credential).

**Code only runs after `/accounts plugin trust <id>`** — a sha256 pin over the
manifest + entry file. Any edit to either revokes trust; the user re-approves it.
Read code before trusting it, the same as you would anyone else's.

## Do I need code? A quick check

1. Static header, extra body field, model rename, custom CA/proxy/cert-check,
   multiple accounts with different proxies/priorities/concurrency caps →
   **no code.** It's all in the settings table above.
2. A header (or query param, or signed cookie) whose value is *computed from the
   request* (HMAC, timestamp, nonce) → **code**, a custom `transport.prepare()`.
3. The vendor's request or response JSON shape isn't one of the four shipped kinds
   (`openai-chat`, `openai-responses`, `anthropic-messages`, `gemini-codeassist`) →
   **code**, a custom `transport` (both `prepare()` and `parse()`) — see
   [`custom-wire-format-example/`](../providers/custom-wire-format-example/). If your
   vendor's shape IS `openai-chat`-compatible and only auth/headers differ, skip this:
   call `ctx.builtins.openaiChatBody(req)` / `ctx.builtins.openaiChatParse(events)`
   (the same functions AMI's own built-in transport uses) instead of re-deriving the
   shape by hand — see `signed-headers-example/` or `session-cookie-example/`.
4. The vendor's login isn't a plain API key or OAuth (a signed service-account file,
   a session cookie, a custom handshake) → **code**, `auth: { kind: 'custom', login, refresh? }`
   (see [`session-cookie-example/`](../providers/session-cookie-example/)).
5. The vendor's usage/quota endpoint doesn't match a shipped parser → **code**,
   `quota: { parser(body) {...} }` (or try `quota: { parser: 'generic' }` first).

## Importing accounts from elsewhere

`/accounts import|export` reads/writes sub2api's own account-data bundle format
(`type: "sub2api-data"`), including its `priority` and `concurrency` fields, which
round-trip into the `/accounts tune` settings above. A sub2api proxy list is **not**
imported — set `tls.proxy` (provider-wide) or `/accounts tune <account> proxy`
(per-account) instead.

## Testing your provider without a live vendor or an LLM

See [`mock-test-vendor/`](../mock-test-vendor/) and the repo root's `test/run.mjs`:
a real installed provider plugin, driven through the full engine against a local
mock HTTP server — no API key, no network call to an actual model.

## All the examples in this category

| Bundle | Shows |
|---|---|
| [`example-openai-compat/`](../providers/example-openai-compat/) | The minimal no-code provider. |
| [`mock-test-vendor/`](../providers/mock-test-vendor/) | A provider pointed at a local mock server, for driving a real installed provider through a test. |
| [`signed-headers-example/`](../providers/signed-headers-example/) | The code path: a custom `transport` computing a per-request signature header instead of Bearer auth. |
| [`session-cookie-example/`](../providers/session-cookie-example/) | The code path: a custom `auth` login hook for a vendor that authenticates with a session cookie instead of a key or OAuth token. |
| [`custom-wire-format-example/`](../providers/custom-wire-format-example/) | The code path for a vendor that ISN'T `openai-chat`-shaped at all: custom request fields, custom streamed-delta shape, custom tool-call delivery, and a custom quota parser. |
| [`../examples/mock-provider-with-skill/`](../examples/mock-provider-with-skill/) | Pairing a provider with a skill that tells the model what it's actually talking to. |
