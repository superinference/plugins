# AMI plugins

[![Test catalog](https://github.com/superinference/plugins/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/superinference/plugins/actions/workflows/test.yml)


AMI's official catalog of example and reusable plugin bundles for
[AMI](https://superinference.org) — shipped as a submodule of the `ami-ui` repo so
it's available by default (installing any entry is still an explicit, opt-in step;
see below). Install any of these — or your own fork of one, or a third-party catalog
following the same patterns — with:

```
/plugin install <path-or-url-or-owner/repo>
```

Browse installed/available plugins with `/plugin list` and `/plugin discover`.

> ## ⚠️ Compliance disclaimer — read before writing a provider plugin
>
> AMI's plugin framework lets you customize how a request to an AI vendor is built —
> headers, auth scheme, session/cookie handling, wire format, retries. **That capability
> is provider-agnostic and this repo's job stops there.** Whether a *specific* way of
> using it is allowed is entirely between you and the vendor whose API you're calling —
> this repo and AMI itself take no position on it and provide no guarantee of
> compliance.
>
> In particular:
> - **A plugin you write, or install from someone else, might violate the target
>   vendor's or LLM provider's Terms of Service** — e.g. accessing a subscription
>   product through an unofficial API, reusing credentials across more requests or
>   accounts than the vendor's terms allow, or impersonating an official client.
>   Read the vendor's ToS and usage policy before pointing a plugin at their API, and
>   you are solely responsible for that decision and its consequences (rate limiting,
>   suspension, legal exposure) — not AMI, not this repo, not its maintainers.
> - **Nothing in this repo is built against, or endorses, any specific vendor's real
>   API.** Every template here targets a fictional `api.example.com` precisely so it
>   never doubles as a working integration with, or a copy of, a real provider's
>   private wire format, endpoints, or anti-abuse measures. Adapting a template to a
>   real vendor is a choice you make and a risk you own.
> - **Spoofing an official client's identity or TLS fingerprint is out of scope by
>   design** — not provided as a feature, not accepted as a contribution to this repo.
>   AMI always identifies itself as AMI (see `AMI_USER_AGENT`); a plugin may add its
>   own headers, but this repo will not host examples built to impersonate another
>   client.
> - Installing *any* third-party plugin (from this catalog or elsewhere) runs its
>   code with your own credentials and, if it ships an `entry`, with AMI's own
>   privileges once you `/accounts plugin trust` it. Read a plugin before trusting or
>   installing it, the same as you would any other code you did not write.

## Categories

AMI's plugin bundle (`.ami-plugin/plugin.json`, or `.claude-plugin/plugin.json` for
cross-framework bundles) can contribute through several independent contribution
points. A bundle may mix more than one; these directories organize examples by their
*primary* contribution point so they're easy to browse.

| Directory | Contribution point | What it adds |
|---|---|---|
| [`providers/`](providers/) | `accounts` | A login/provider client AMI can route `sub:<id>/<model>` requests through — auth, wire transport, model list, quota reader. |
| `skills/` | `skills/*/SKILL.md` | Packaged instructions (a "stance") the model can load with `/skill`. |
| `commands/` | `commands/*.toml` | Custom slash commands (`description` + `prompt`). |
| `agents/` | `agents/*.md` | Agent definitions for subagent delegation. |
| `hooks/` | `hooks.json` | Hook handlers for tool-call/session lifecycle events. |
| `examples/` | (mixed) | Bundles that combine several of the above, for reference. |

Each category has more than one template, each showing a different facet:

| Bundle | Category | Shows |
|---|---|---|
| `providers/example-openai-compat` | providers | The minimal no-code provider declaration. |
| `providers/mock-test-vendor` | providers | A provider meant for driving tests, not production traffic. |
| `providers/signed-headers-example` | providers | The code path: a custom `transport` computing a signed header instead of Bearer auth. |
| `providers/session-cookie-example` | providers | The code path: a custom `auth` login hook for a vendor that authenticates with a session cookie. |
| `providers/custom-wire-format-example` | providers | The code path for a vendor whose request/response JSON isn't `openai-chat`-shaped at all: custom fields, custom streamed deltas, custom quota parser. |
| `skills/hello-skill` | skills | The minimal model-invoked skill. |
| `skills/always-on-stance-skill` | skills | A "stance" skill (`auto-allow-patterns` → `isStanceSkill()` true). |
| `commands/hello-command` | commands | The minimal `$ARGUMENTS`-expanding command. |
| `commands/shell-command` | commands | A command embedding a `` !`shell` `` placeholder. |
| `agents/hello-agent` | agents | The minimal sub-agent. |
| `agents/restricted-tools-agent` | agents | A sub-agent scoped to a minimal read-only tool allowlist. |
| `hooks/hello-hooks` | hooks | The minimal single-event hook. |
| `hooks/session-lifecycle-hooks` | hooks | Hooks spanning two lifecycle events in one bundle. |
| `examples/composite-example` | examples | A skill + command + agent + hook in one bundle. |
| `examples/mock-provider-with-skill` | examples | A provider paired with a skill that explains it to the model. |

### Why `providers/` and not `auth/` or `clients/`

The manifest's own key is `accounts.providers[]`, and the runtime types are
`ProviderSettings` / `ResolvedPlugin` — "providers" matches the vocabulary already in
the code, and it covers more than authentication (transport, quota, model list).

## Writing your own provider plugin

See [`providers/README.md`](providers/README.md) for the full reference: every
declarative setting (headers, TLS, proxy, model mapping, retries), the per-account
scheduler (round-robin, sticky sessions, concurrency slots, cooldowns, priority), a
no-code-vs-code decision tree, and the code (`entry`) hook contract for a vendor the
declarative settings can't cover — e.g. computed/signed headers, a non-standard wire
format or auth scheme. It's written to answer "can I customize this as much as a
dedicated API gateway lets me" directly, including what's deliberately out of scope
(billing/usage-reselling features) and why.

Quick start: copy [`providers/example-openai-compat/`](providers/example-openai-compat/),
point it at your vendor, `/plugin install` it. Need code for computed/signed headers?
Copy [`providers/signed-headers-example/`](providers/signed-headers-example/). Need
code because your vendor authenticates with a session cookie instead? Copy
[`providers/session-cookie-example/`](providers/session-cookie-example/). Need code
because your vendor's request/response JSON isn't `openai-chat`-shaped at all? Copy
[`providers/custom-wire-format-example/`](providers/custom-wire-format-example/).

Full contribution-point reference (types, every hook): `common/src/subscription-login/PLUGINS.md`
in the `ami-ui` repo.

## Testing this catalog

`test/run.mjs` installs every bundle in this repo's working tree (by local path,
not from GitHub) into a real `ami` process and drives each one end to end against
a local mock HTTP vendor — no API key, no network calls to a model provider, fully
deterministic. It resolves the binary to test in this order:

1. `AMI_BIN` — an explicit override, e.g. a dev build:
   ```
   AMI_BIN="node /path/to/ami-ui/cli/dist/superinference.mjs" node test/run.mjs
   ```
2. `ami` already on `PATH`.
3. Otherwise it installs the **latest released** binary via the public installer
   (`https://www.superinference.org/install.sh`) — the same one the `ami-ci`
   repo's suites use.

```
npm test
# or directly:
node test/run.mjs

# against a local dev build instead of the released binary (same AMI_BIN override,
# assumes the ami-ui monorepo layout — cli/dist built at ../cli relative to here):
npm run test:local
```

Coverage is two-layered:

- **Install coverage** (every catalog entry): dynamic — every entry in
  `.ami-plugin/marketplace.json` is installed and checked, so a new template added
  to this repo is covered automatically with no list to keep in sync.
- **Behavioral coverage** (does it actually DO the thing it claims): a dedicated
  `section(...)` per contribution point that exercises it through a real turn —
  a command's expanded prompt reaching the vendor, a hook's PreToolUse/SessionStart/
  PostToolUse firing (proven via a marker file it appends, since a successful
  synchronous hook's own stdout/stderr is intentionally not surfaced in `ami`'s
  output), a skill/command/agent/hook bundle's pieces all showing up together
  (`composite-example`), a provider+skill pair actually serving a turn
  (`mock-provider-with-skill`), the `task` tool delegating end to end to a named
  sub-agent (`hello-agent`), and a tool-restricted sub-agent's allowlist being
  enforced at the engine level — not just instructed — by inspecting which tools
  its OWN model call was offered (`restricted-tools-agent`). Every catalog entry
  has at least one of these; add one for any new template that does more than
  install cleanly.

CI runs this on every push/PR (see `.github/workflows/test.yml`), always against
the latest **released** `ami` binary — use `npm run test:local` to iterate
against your own dev build first.

The *real* `/plugin marketplace add superinference/plugins` flow (adding this
catalog by name from GitHub, which a local path cannot do — the name
`superinference` is reserved against impersonation and only provable
`github.com/superinference` provenance may claim it) is covered separately in the
`ami-ci` repo's `tests/plugins.sh`, which installs the latest released `ami` and
adds this catalog from the real pushed repo.
