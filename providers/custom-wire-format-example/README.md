# custom-wire-format-example

A template for the case where your vendor's API isn't shaped like OpenAI chat
at all: different request fields, a different streamed-delta shape, a
different way of delivering tool calls, different usage field names, and a
different quota/balance response. Everything here targets a fictional
`api.example.com` — copy the directory and replace every shape with your
vendor's actual documented format.

If your vendor already speaks OpenAI-chat (or Anthropic messages, or one of
AMI's other built-in [transport kinds](../README.md#2-pick-a-transport-kind))
and only the *auth* differs, you don't need this — see
[`signed-headers-example`](../signed-headers-example) or
[`session-cookie-example`](../session-cookie-example) instead. This template
is for when the body shapes themselves differ.

## What it shows

| Axis | AMI's neutral shape | This vendor's shape |
| --- | --- | --- |
| Request | `{ model, system?, messages: [{role, content}], tools?, maxTokens? }` | `{ model, input: [{role, text}], tools?: [{name, args_schema}], max_len? }` |
| Streamed text | `{ type: 'text', text }` | `data: {"delta": "..."}` |
| Tool call | `{ type: 'tool_call', id, name, input }`, built incrementally elsewhere | `data: {"tool": {"call_id", "name", "args"}}` — delivered as ONE complete object, not accumulated piece by piece |
| Stop/usage | `{ type: 'done', stopReason }` / `{ type: 'usage', inputTokens, outputTokens }` | `data: {"done": true, "finish": "stop"|"tool"|"length", "tokens_in", "tokens_out"}` |
| Quota | `{ windows: [{ name, usedPercent, resetsAt? }] }` | `{ "balance_pct_remaining": N, "resets_at": "...", "plan_name": "..." }` — note this is a *remaining* percentage, inverted by the parser |

`transport.cjs` has one function per row: `prepare()` builds the request,
`parse()` reshapes the stream, and the `quota.parser()` reshapes the balance
response. Nothing else in AMI needs to know this vendor's field names — once
the three functions translate in both directions, every other feature
(scheduling, priority, `/accounts usage`, retries, model mapping) works
exactly like it does for a built-in provider.

## Try it

```
/plugin install ./providers/custom-wire-format-example   # from a local clone
/accounts plugin trust custom-wire-format-example         # read transport.cjs first
/accounts login custom-wire-format-example --key sk-...
/accounts test custom-wire-format-example hello
/accounts usage custom-wire-format-example
```

## Adapting this to your vendor

1. Read your vendor's actual API reference for the request body, the
   streamed-event shape (or whether it streams at all — AMI's transport layer
   expects an SSE-framed body; a vendor's non-streaming JSON response doesn't
   fit this hook and needs a different integration approach), the tool-call
   delivery pattern, and the usage/quota response.
2. Rewrite `prepare()`'s body construction to match the request shape exactly.
3. Rewrite `parse()`'s `if (d.xxx)` checks to match the streamed shape. Keep
   yielding AMI's neutral `StreamEvent`s (`text` / `thinking` / `tool_call` /
   `usage` / `done`) — that part never changes.
4. Rewrite the `quota.parser()` body to read your vendor's actual balance
   fields into `{ windows: [{ name, usedPercent, resetsAt? }] }`.
5. Delete the axes you don't need. A vendor with no tool-calling support
   doesn't need the `tool` branch; one with no usage reporting can skip the
   `usage` event.
