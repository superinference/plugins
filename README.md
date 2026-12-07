# AMI plugins

A catalog of example and reusable plugin bundles for [AMI](https://superinference.org).
Install any of these — or your own fork of one — with:

```
/plugin install <path-or-url-or-owner/repo>
```

Browse installed/available plugins with `/plugin list` and `/plugin discover`.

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

See [`providers/example-openai-compat/`](providers/example-openai-compat/) for a
working, no-code template: copy it, point it at your vendor, `/plugin install` it. For
a vendor that needs its own wire format, a plugin's `entry` (CommonJS) can export a
custom `{ prepare, parse, refineError? }` transport — that code only runs after
`/accounts plugin trust <id>` (sha256-pinned to the manifest + entry; any edit revokes
trust).

Full contribution-point reference: `common/src/subscription-login/PLUGINS.md` in the
`ami-ui` repo.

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
```

Coverage is dynamic: every entry in `.ami-plugin/marketplace.json` is installed and
checked, so a new template added to this repo is covered automatically. CI runs this
on every push/PR (see `.github/workflows/test.yml`).

The *real* `/plugin marketplace add superinference/plugins` flow (adding this
catalog by name from GitHub, which a local path cannot do — the name
`superinference` is reserved against impersonation and only provable
`github.com/superinference` provenance may claim it) is covered separately in the
`ami-ci` repo's `tests/plugins.sh`, which installs the latest released `ami` and
adds this catalog from the real pushed repo.
