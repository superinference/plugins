// Code hooks for the 'custom-wire-format-example' provider (CommonJS). Runs inside
// AMI with its full privileges — AMI only loads this after an explicit, content-
// hash-pinned approval: /accounts plugin trust custom-wire-format-example
// Any edit to this file (or the manifest) invalidates that approval.
//
// WHY THIS NEEDS CODE, not just the declarative 'openai-chat' transport kind:
// signed-headers-example and session-cookie-example both still SPEAK plain
// OpenAI-chat JSON — only the auth header differs. This template is for the
// other, equally common case: the vendor's request body, its streamed deltas,
// its tool-call shape, its usage fields and its quota/balance endpoint are all
// named and structured differently from every AMI-built-in transport. There is
// no declarative setting for "my vendor calls the field `input` instead of
// `messages`" — that is a reshape, and a reshape is code.
//
// This vendor is entirely fictional. Nothing here targets or was tested
// against a real API — copy it and replace every shape below with your
// vendor's actual documented request/response/quota format.
module.exports = {
  providers: {
    'custom-wire-format-example': {
      // ---- 1. Request shape -------------------------------------------------
      // AMI's neutral ChatRequest is { model, system?, messages, tools?, maxTokens?,
      // temperature?, reasoning? }. This fictional vendor wants a flat `input`
      // array of { role, text } (no content blocks, no separate system field —
      // system goes in as the first input item) and `max_len` instead of
      // `max_tokens`. Tool calls it returns as ONE complete object per call
      // (not incremental deltas), and it wants `tools` as { name, args_schema }.
      transport: {
        async prepare(req, ctx) {
          const input = [];
          if (req.system) input.push({ role: 'system', text: req.system });
          for (const m of req.messages) {
            if (typeof m.content === 'string') {
              input.push({ role: m.role, text: m.content });
              continue;
            }
            const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
            if (text) input.push({ role: m.role, text });
            for (const b of m.content) {
              if (b.type === 'tool_result') input.push({ role: 'tool', text: b.content, call_id: b.toolUseId });
            }
          }
          const body = { model: req.model, input, stream: true };
          if (req.maxTokens) body.max_len = req.maxTokens;
          if (req.tools && req.tools.length) {
            body.tools = req.tools.map((t) => ({ name: t.name, args_schema: t.inputSchema }));
          }
          return {
            url: `${ctx.baseUrl.replace(/\/+$/, '')}/generate`,
            headers: {
              'content-type': 'application/json',
              accept: 'text/event-stream',
              authorization: `Bearer ${ctx.accessToken}`,
            },
            body: JSON.stringify(body),
          };
        },

        // ---- 2. Streamed response shape -------------------------------------
        // Every `data:` line here is this vendor's own JSON, not OpenAI's
        // `choices[0].delta`. Pattern observed:
        //   {"delta": "partial text"}                              — text chunk
        //   {"tool": {"call_id": "c1", "name": "x", "args": {...}}} — ONE complete
        //     tool call, not accumulated piece by piece like OpenAI's tool_calls[].
        //   {"done": true, "finish": "stop"|"tool"|"length",
        //    "tokens_in": N, "tokens_out": M}                       — terminal event
        // AMI's engine only cares about the neutral StreamEvent union
        // (text/thinking/tool_call/usage/done) — everything above gets translated
        // to that here, once, in this one function.
        async *parse(events) {
          let stop = 'end_turn';
          for await (const ev of events) {
            let d;
            try { d = JSON.parse(ev.data); } catch { continue; }
            if (d.error) throw new Error(d.error.message || 'stream error');
            if (typeof d.delta === 'string' && d.delta) yield { type: 'text', text: d.delta };
            if (d.tool) {
              yield { type: 'tool_call', id: d.tool.call_id || '', name: d.tool.name || '', input: d.tool.args || {} };
              stop = 'tool_use';
            }
            if (d.done) {
              if (typeof d.tokens_in === 'number' || typeof d.tokens_out === 'number') {
                yield { type: 'usage', inputTokens: d.tokens_in || 0, outputTokens: d.tokens_out || 0 };
              }
              if (d.finish === 'length') stop = 'max_tokens';
              else if (d.finish === 'tool') stop = 'tool_use';
              else if (stop !== 'tool_use') stop = 'end_turn';
            }
          }
          yield { type: 'done', stopReason: stop };
        },
      },

      // ---- 3. Quota/balance endpoint shape ---------------------------------
      // settings.quotaUrl (set in the manifest above) points AMI at this
      // vendor's balance endpoint; `url`/`method` below are optional overrides
      // of that same thing (shown for completeness — you only need one). The
      // parser gets the already-JSON-parsed response body and must return
      // AMI's neutral QuotaSnapshot: { plan?, windows: [{name, usedPercent,
      // resetsAt?}], limitReached?, credits? }. This vendor reports one window
      // as a *remaining* percentage (not *used*), so the parser inverts it.
      quota: {
        method: 'GET',
        parser(body) {
          const remainingPct = typeof body.balance_pct_remaining === 'number' ? body.balance_pct_remaining : undefined;
          const windows = [];
          if (remainingPct !== undefined) {
            windows.push({
              name: 'balance',
              usedPercent: Math.max(0, Math.min(100, 100 - remainingPct)),
              resetsAt: body.resets_at ? Date.parse(body.resets_at) || undefined : undefined,
            });
          }
          return { plan: body.plan_name, windows };
        },
      },
    },
  },
};
