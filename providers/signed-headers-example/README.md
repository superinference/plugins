# signed-headers-example

A `providers/` plugin demonstrating the **code path**: a CommonJS `entry` that
contributes a custom `transport` (`prepare`/`parse`/`refineError`), for when a
vendor needs something declarative config can't express.

## Try the declarative knobs first

Most "I need to customize the request" asks don't need code at all:

```
/accounts set <id> headers.X-My-Header some-value   # static header
/accounts set <id> tls.caFile /path/to/ca.pem        # custom CA
/accounts set <id> tls.rejectUnauthorized false      # self-signed endpoint (testing only)
/accounts set <id> tls.proxy http://proxy:8080       # forward proxy
/accounts set <id> extraBody.some_field value        # extra top-level request field
```

See the `providers/example-openai-compat` template for the declarative-only case.

## When you actually need code

`transport.cjs` in this bundle replaces the plain `Authorization: Bearer <key>`
header with a **computed** one: `X-Signature: HMAC-SHA256(timestamp + "." +
body, apiKey)` plus `X-Timestamp`. No static `headers.*` setting can do that —
the signature depends on that request's own body, computed at request time.
This is the same shape a sub2api-style gateway (or any vendor using
request-signing instead of a bearer token) typically needs.

`prepare(req, ctx)` builds the outgoing `{ url, headers, body }` from AMI's
neutral `ChatRequest`; `parse(events)` turns the vendor's SSE stream back into
AMI's neutral `StreamEvent`s. This example keeps the body/response shape
identical to plain OpenAI chat-completions (only the headers change) so it's a
minimal diff to start from — if your vendor's request or response JSON shape
is *also* different, that's the same two functions: build what your vendor
wants, parse what it sends back.

## Using it

```
/plugin install providers/signed-headers-example
/accounts plugin trust signed-headers-example   # required: this bundle runs code
/accounts set signed-headers-example baseUrl https://your-vendor.example.com/v1
/accounts login signed-headers-example --key YOUR_KEY
```

`/accounts plugin trust` is required every time the manifest or `transport.cjs`
changes (content-hash-pinned) — AMI refuses to run code it hasn't seen you
approve. Read `transport.cjs` before trusting it, same as you would for anyone
else's code.

## As a starting point for your own gateway-style provider

1. Copy this directory, rename it and the `id`/`label`/`entry` filename.
2. In `transport.cjs`, replace `sign()` and the `headers` object in `prepare()`
   with whatever your vendor's auth scheme actually needs.
3. If the request/response JSON shape differs too, edit `buildBody()` and
   `parse()` to match your vendor's wire format instead of OpenAI's.
4. `/plugin install <path-to-your-plugin>`, then `/accounts plugin trust <id>`.

See `../../README.md` for the full plugin category list and contribution-point
reference, and `providers/mock-test-vendor` for how to drive a provider plugin
through a local mock HTTP server in a test (no live vendor needed).
