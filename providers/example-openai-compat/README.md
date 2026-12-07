# example-openai-compat

A template `providers/` plugin: a declarative, no-code AMI provider for any vendor that
speaks the OpenAI chat-completions wire format and authenticates with a plain API key.

## Use it as-is (point it at your vendor)

```
/accounts set example-openai-compat baseUrl https://your-vendor.example.com/v1
/accounts login example-openai-compat --key YOUR_KEY
/accounts test example-openai-compat
```

Then address it as `sub:example-openai-compat/<model-id>`.

## Use it as a starting point for your own provider

1. Copy this directory, rename it and the `id`/`label` in `.ami-plugin/plugin.json`.
2. Point `settings.baseUrl` at your vendor and list your real `models`.
3. If your vendor needs a different wire format than plain OpenAI chat completions,
   change `transport` to one of the other shipped kinds (`anthropic-messages`,
   `openai-responses`, `gemini-codeassist`), or add a code `entry` exporting your own
   `{ prepare, parse, refineError? }` transport for something the shipped kinds can't
   speak (code entries require `/accounts plugin trust <id>` before they run).
4. `/plugin install <path-to-your-plugin>` (a local path, a URL, or `owner/repo` on GitHub).

See `../../README.md` for the full plugin category list and contribution-point reference.
