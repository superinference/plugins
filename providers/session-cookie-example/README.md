# session-cookie-example

A `providers/` plugin demonstrating the **other** common non-standard auth shape
(alongside [`signed-headers-example/`](../signed-headers-example/)'s computed
signature): a vendor that authenticates like a logged-in browser tab — a session
cookie — rather than a Bearer API key or OAuth token.

This is a generic template, not a real integration: it targets a fictional
`api.example.com` and a made-up `session` cookie name. See the repo's root
[README disclaimer](../../README.md) before pointing a copy of it at any real
vendor.

## The mechanism

- **`auth: "custom"` + a `login()` hook** (`transport.cjs`) turns a pasted cookie
  value into the account's stored credential — there's no key format to validate
  and nothing to exchange, just storage.
- **A custom `transport.prepare()`** attaches `Cookie: session=<value>` instead of
  the usual `Authorization: Bearer <token>` header AMI sends by default.
- **No `refresh()` hook.** A raw session cookie generally can't be silently
  renewed from inside AMI — only the vendor's own login flow can mint a new one. A
  401 surfaces as "log in again," not a failed background refresh. If your real
  vendor's session CAN be extended with a keepalive call, add `refresh(ctx)` and
  call it there instead.

## Using it

```
/plugin install providers/session-cookie-example
/accounts plugin trust session-cookie-example   # required: this bundle runs code
/accounts set session-cookie-example baseUrl https://your-vendor.example.com/v1
/accounts login session-cookie-example --key <cookie value you copied from a browser login>
```

## As a starting point for your own cookie/session-based provider

1. Copy this directory, rename it and the `id`/`label`/`entry` filename.
2. In `transport.cjs`, change `COOKIE_NAME` to whatever your vendor actually calls
   its session cookie, and adjust `login()`'s validation to match its real format.
3. If your vendor's session CAN be refreshed (a keepalive endpoint, a refresh
   cookie), implement `refresh(ctx)` next to `login()` — same shape, called
   automatically near expiry or after a 401.
4. If the request/response JSON shape also differs from plain OpenAI chat
   completions, edit `buildBody()` and `parse()` to match it (see
   `signed-headers-example`'s README for that half in more detail).
5. `/plugin install <path-to-your-plugin>`, then `/accounts plugin trust <id>`.

See [`../README.md`](../README.md) for the full provider-plugin reference
(declarative settings, the multi-account scheduler, the no-code-vs-code decision
tree) and `../mock-test-vendor/` for driving a provider through a local mock HTTP
server in a test.
