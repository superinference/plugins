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
