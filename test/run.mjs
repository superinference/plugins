#!/usr/bin/env node
// Install this catalog, from its LOCAL checkout, into the real `ami` binary
// and drive it end to end — no mocking of AMI itself. A local mock HTTP
// server stands in for the model vendor, so no API key is needed and the
// suite is fully deterministic.
//
// Binary resolution (first match wins):
//   1. AMI_BIN env var — an explicit path/command, e.g. a dev bundle:
//        AMI_BIN="node /path/to/ami-ui/cli/dist/superinference.mjs" node test/run.mjs
//   2. `ami` already on PATH.
//   3. The latest RELEASED binary, installed fresh via the public installer
//      (https://www.superinference.org/install.sh), the same one `ami-ci`
//      uses — see tests/ci-install.sh in the `ci` repo for the install-side
//      convention this mirrors.
//
// Catalog coverage is DYNAMIC: every entry in .ami-plugin/marketplace.json is
// installed and checked. Add a new template plugin to this repo and it is
// automatically covered here — no list to keep in sync.
//
// Run: node test/run.mjs
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';
import * as http from 'node:http';
import * as crypto from 'node:crypto';

const REPO_ROOT = path.dirname(path.dirname(url.fileURLToPath(import.meta.url)));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  const glyph = ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m';
  console.log(`  ${glyph}  ${name}${detail ? ' — ' + detail : ''}`);
}
function section(title) {
  console.log(`\n\x1b[1m── ${title} ──\x1b[0m`);
}

// ─── Resolve the ami binary ──────────────────────────────────────────────
function resolveAmi() {
  if (process.env.AMI_BIN) return process.env.AMI_BIN.split(' ');
  const onPath = spawnSync('command', ['-v', 'ami'], { shell: true });
  if (onPath.status === 0 && onPath.stdout.toString().trim()) return ['ami'];
  console.log('No AMI_BIN set and `ami` not on PATH — installing the latest release via the public installer…');
  const installDir = path.join(os.homedir(), '.local', 'bin');
  const install = spawnSync('bash', ['-c', 'curl -fsSL https://www.superinference.org/install.sh | bash'], { stdio: 'inherit' });
  if (install.status !== 0) {
    console.error('Install failed. Set AMI_BIN to a working binary/command and re-run.');
    process.exit(1);
  }
  return [path.join(installDir, 'ami')];
}
const AMI = resolveAmi();

function runAmi(args, env, timeoutMs = 60000, cwd = REPO_ROOT) {
  return new Promise((resolve) => {
    const child = spawn(AMI[0], [...AMI.slice(1), ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

// ─── Mock OpenAI-compatible vendor ─────────────────────────────────────────
async function startMockVendor() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ url: req.url, body, headers: req.headers });

      // custom-wire-format-example's quota endpoint: a plain (non-streamed) JSON
      // response in that vendor's own balance shape, not OpenAI's.
      if (req.url.endsWith('/balance')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ balance_pct_remaining: 73, resets_at: '2030-01-01T00:00:00Z', plan_name: 'example-plan' }));
        return;
      }
      // custom-wire-format-example's generate endpoint: this vendor's own SSE
      // payload shape (`delta`/`tool`/`done`), not OpenAI's `choices[0].delta`.
      if (req.url.endsWith('/generate')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n');
        send({ delta: 'WIRE-FORMAT-TEST-OK' });
        send({ done: true, finish: 'stop', tokens_in: 7, tokens_out: 3 });
        res.end();
        return;
      }

      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* ignore */ }
      const messages = parsed?.messages ?? [];
      const systemText = messages.find((m) => m.role === 'system')?.content ?? '';
      const hasToolResult = messages.some((m) => m.role === 'tool');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n');
      const toolCall = (id, name, args) => {
        send({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] });
        send({ object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
      };
      const text = (content) => {
        send({ id: 'c2', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] });
        send({ object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      };
      // hello-agent's OWN sub-agent turn (the task tool's child engine call) —
      // distinguished by a phrase unique to hello-agent.md's system prompt.
      if (systemText.includes('minimal template sub-agent')) {
        text('Hello! I was asked to: say hi and confirm delegation worked.');
      // restricted-tools-agent's OWN sub-agent turn — distinguished the same way.
      // The point of this branch existing at all is that the TEST inspects what
      // `parsed.tools` this very request offered (captured in `seen`), not what
      // this reply says — proving the allowlist is enforced at the engine level.
      } else if (systemText.includes('narrow-purpose, read-only delegate')) {
        text('Acknowledged — read-only lookup complete, nothing written.');
      } else if (body.includes('delegate a greeting to hello-agent') && !hasToolResult) {
        toolCall('call_task_1', 'task', { subagent_type: 'hello-agent', description: 'greet', prompt: 'say hi and confirm delegation worked' });
      } else if (body.includes('delegate a read-only lookup to restricted-tools-agent') && !hasToolResult) {
        toolCall('call_task_2', 'task', { subagent_type: 'restricted-tools-agent', description: 'lookup', prompt: 'look up something read-only' });
      } else if (body.includes('run a shell command') && !hasToolResult) {
        toolCall('call_1', 'bash', { command: 'echo hi' });
      } else {
        text('PLUGIN-TEST-OK');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, seen, close: () => server.close() };
}

async function main() {
  console.log('\x1b[1mAMI plugins — local catalog install, end to end\x1b[0m');
  console.log(`Binary: ${AMI.join(' ')}`);
  console.log(`Catalog: ${REPO_ROOT} (local checkout)`);

  const marketplacePath = fs.existsSync(path.join(REPO_ROOT, '.ami-plugin', 'marketplace.json'))
    ? path.join(REPO_ROOT, '.ami-plugin', 'marketplace.json')
    : path.join(REPO_ROOT, '.claude-plugin', 'marketplace.json');
  const catalog = JSON.parse(fs.readFileSync(marketplacePath, 'utf8'));
  const names = catalog.plugins.map((p) => p.name);

  section('Prerequisites');
  check('marketplace.json readable', true, `${catalog.name}, ${names.length} plugins`);

  const vendor = await startMockVendor();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ami-plugins-home-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ami-plugins-data-'));
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ami-plugins-proj-'));
  // Grant folder trust up front — the same persisted state a real user leaves
  // behind after accepting the trust dialog once. Without it, a project-sourced
  // OR plugin-sourced hooks.json is silently skipped (HookManager.loadFromFile's
  // "workspace not trusted" gate applies to both), which would make every hook
  // in this catalog silently inert in CI despite installing cleanly.
  fs.mkdirSync(path.join(proj, '.ami'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.ami', 'config.json'), JSON.stringify({ hasTrustDialogAccepted: true }));
  const baseEnv = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, SUPERINFERENCE_DATA_DIR: dataDir,
    AI_API_KEY: 'local-test-key', AI_BASE_URL: `http://127.0.0.1:${vendor.port}/v1`, AI_MODEL: 'm',
    AMI_SANDBOX: 'off', NO_COLOR: '1', TERM: 'dumb', SI_NO_SPLASH: '1',
  };
  // Runs with cwd=proj (an isolated per-run temp dir, cleaned up in `finally`) so a
  // hook or command that reads/writes relative to the current directory (shell
  // placeholders, a hook writing a marker file) never touches this checkout.
  const amiHere = (args, cwd = proj) => runAmi(args, baseEnv, 60000, cwd);

  try {
    // A LOCAL path cannot prove github.com/superinference provenance, and
    // this catalog's name ("superinference") is reserved against
    // impersonation (see RESERVED_NAMES in ami-ui's marketplace-manager) — so
    // `/plugin marketplace add <local-path>` is correctly rejected here. That
    // flow (adding the real catalog BY NAME) is covered separately against
    // the pushed GitHub repo (see ami-ci's tests/plugins.sh). This harness
    // instead installs each entry DIRECTLY by its own source path, which
    // exercises exactly what matters for a local/PR checkout: does the
    // bundle AS LAID OUT RIGHT NOW actually install and work.
    section('Install coverage (every catalog entry, by local path)');
    let failed = 0;
    for (const entry of catalog.plugins) {
      const srcPath = path.join(REPO_ROOT, entry.source);
      const install = await amiHere(['--prompt', 'x', '--run-command', `/plugin install ${srcPath}`, '--yolo', '--output-format', 'json']);
      const ok = /✓/.test(install.err);
      check(`install/${entry.name}`, ok, ok ? undefined : install.err.slice(-200));
      if (!ok) failed++;
    }
    check(`Install coverage gate: ${names.length - failed}/${names.length}`, failed === 0);

    section('Introspect visibility');
    const introspectRaw = await runAmi(['--introspect'], { ...baseEnv }, 30000);
    let introspect = null;
    try { introspect = JSON.parse(introspectRaw.out); } catch { /* ignore */ }
    check('introspect/available', !!introspect?.version);
    for (const sk of ['hello-skill', 'always-on-stance-skill', 'composite-skill', 'mock-vendor-usage']) {
      const tier = introspect?.skills?.find((s) => s.name === sk)?.tier;
      check(`introspect/skill/${sk}: tier=installed`, tier === 'installed', `got: ${tier ?? 'not found'}`);
    }
    for (const cmd of ['hello', 'pwd-context', 'composite']) {
      const found = (introspect?.pluginCommands ?? []).some((c) => c.name === cmd);
      check(`introspect/command/${cmd}: discoverable`, found);
    }

    section('Behavioral: a plugin command injects a real turn');
    vendor.seen.length = 0;
    const cmdOut = await amiHere(['--prompt', 'x', '--run-command', '/hello local-test-crew', '--yolo', '--output-format', 'json']);
    const chatBody = vendor.seen.find((s) => s.url === '/v1/chat/completions')?.body ?? '';
    check(
      'behavior/hello: expanded prompt reached the vendor (not discarded, not sent literally)',
      chatBody.includes('local-test-crew') && !chatBody.includes('/hello local-test-crew'),
      cmdOut.err.slice(-200),
    );

    section('Behavioral: a plugin hook does not block a real tool call');
    const hookOut = await amiHere(['--prompt', 'run a shell command', '--yolo', '--output-format', 'json', '--max-turns', '3']);
    let hookJson = null;
    try { hookJson = JSON.parse(hookOut.out); } catch { /* ignore */ }
    const bashOk = (hookJson?.toolCalls ?? []).some((t) => t.toolName === 'bash' && t.isError === false);
    check('behavior/hooks: bash tool call succeeded with hooks installed', bashOk, hookOut.err.slice(-200));
    // A successful SYNCHRONOUS hook's stdout/stderr is intentionally not surfaced
    // in ami's own output (by design, both frontends) — "didn't block" above is
    // not proof it fired. Each template hook also appends to its own relative
    // marker file for exactly this reason: proof it actually ran, from outside.
    check(
      'behavior/hello-hooks: PreToolUse hook actually ran (left its marker file)',
      fs.existsSync(path.join(proj, '.hello-hooks-fired')),
    );
    check(
      'behavior/session-lifecycle-hooks: SessionStart hook actually ran (left its marker file)',
      fs.existsSync(path.join(proj, '.session-lifecycle-start-fired')),
    );
    check(
      'behavior/session-lifecycle-hooks: PostToolUse hook actually ran (left its marker file)',
      fs.existsSync(path.join(proj, '.session-lifecycle-posttool-fired')),
    );

    section("Behavioral: a plugin command's shell-placeholder (!`cmd`) is expanded, not sent literally");
    vendor.seen.length = 0;
    const shellCmdOut = await amiHere(['--prompt', 'x', '--run-command', '/pwd-context plugin-ci-question', '--yolo', '--output-format', 'json']);
    const shellCmdBody = vendor.seen.find((s) => s.url === '/v1/chat/completions')?.body ?? '';
    check(
      'behavior/shell-command: !`pwd`/!`git status` placeholders are expanded before the turn is submitted',
      shellCmdBody.includes(proj) && shellCmdBody.includes('plugin-ci-question') && !shellCmdBody.includes('!`pwd`'),
      shellCmdOut.err.slice(-200),
    );

    section("Behavioral: a composite bundle's command contribution injects a real turn");
    vendor.seen.length = 0;
    const compositeOut = await amiHere(['--prompt', 'x', '--run-command', '/composite plugin-ci-composite', '--yolo', '--output-format', 'json']);
    const compositeBody = vendor.seen.find((s) => s.url === '/v1/chat/completions')?.body ?? '';
    check(
      "behavior/composite-example: command contribution injects a real turn (alongside its skill, agent and hook)",
      compositeBody.includes("composite-example plugin's command contribution") && compositeBody.includes('plugin-ci-composite'),
      compositeOut.err.slice(-200),
    );

    section('Behavioral: a provider+skill paired bundle — the paired provider actually serves a real turn');
    await amiHere([
      '--prompt', 'x', '--yolo', '--output-format', 'json',
      '--run-command', '/reload-plugins',
      '--run-command', `/accounts set mock-provider-with-skill baseUrl http://127.0.0.1:${vendor.port}/v1`,
      '--run-command', '/accounts login mock-provider-with-skill --key test-key',
    ]);
    vendor.seen.length = 0;
    const pairedOut = await runAmi(['--model', 'sub:mock-provider-with-skill/mock-model', '--prompt', 'say hi', '--max-turns', '1', '--output-format', 'json'], baseEnv, 60000, proj);
    const pairedOk = !!vendor.seen.find((s) => s.url === '/v1/chat/completions');
    check(
      "behavior/mock-provider-with-skill: the bundle's own provider contribution serves a real turn",
      pairedOk,
      pairedOut.err.slice(-200),
    );

    section('Behavioral: a named sub-agent plugin is delegated to via the task tool, end to end');
    vendor.seen.length = 0;
    const agentOut = await amiHere(['--prompt', 'delegate a greeting to hello-agent', '--yolo', '--output-format', 'json', '--max-turns', '4']);
    let agentJson = null;
    try { agentJson = JSON.parse(agentOut.out); } catch { /* ignore */ }
    const taskCall = (agentJson?.toolCalls ?? []).find((t) => t.toolName === 'task');
    const subAgentSeen = vendor.seen.some((s) => {
      try { return (JSON.parse(s.body).messages || []).find((m) => m.role === 'system')?.content?.includes('minimal template sub-agent'); } catch { return false; }
    });
    check(
      'behavior/hello-agent: the task tool delegates to the installed agent, end to end (its own request reached the vendor)',
      subAgentSeen && !!taskCall && taskCall.isError === false,
      agentOut.err.slice(-200),
    );

    section("Behavioral: a tool-restricted sub-agent's allowlist is enforced at the engine level, not just instructed");
    vendor.seen.length = 0;
    const restrictedOut = await amiHere(['--prompt', 'delegate a read-only lookup to restricted-tools-agent', '--yolo', '--output-format', 'json', '--max-turns', '4']);
    const restrictedReq = vendor.seen.find((s) => {
      try { return (JSON.parse(s.body).messages || []).find((m) => m.role === 'system')?.content?.includes('narrow-purpose, read-only delegate'); } catch { return false; }
    });
    let restrictedBody = null;
    try { restrictedBody = JSON.parse(restrictedReq?.body ?? '{}'); } catch { /* ignore */ }
    const offeredTools = (restrictedBody?.tools ?? []).map((t) => t.function?.name);
    const restrictedOk = !!restrictedReq && !offeredTools.includes('bash') && !offeredTools.includes('file_edit') && offeredTools.includes('file_read');
    check(
      "behavior/restricted-tools-agent: the sub-agent's OWN model call only offers its allowlisted tools (bash/file_edit excluded)",
      restrictedOk,
      restrictedOk ? undefined : `offered: ${JSON.stringify(offeredTools)} ${restrictedOut.err.slice(-200)}`,
    );

    section("Behavioral: a provider plugin's code path (custom transport) rewrites auth headers");
    const SIGNING_KEY = 'test-signing-key';
    await amiHere([
      '--prompt', 'x', '--yolo', '--output-format', 'json',
      '--run-command', '/reload-plugins',
      '--run-command', '/accounts plugin trust signed-headers-example',
      '--run-command', `/accounts set signed-headers-example baseUrl http://127.0.0.1:${vendor.port}/v1`,
      '--run-command', `/accounts login signed-headers-example --key ${SIGNING_KEY}`,
    ]);
    vendor.seen.length = 0;
    const signedOut = await runAmi(['--model', 'sub:signed-headers-example/example-model-1', '--prompt', 'say hi', '--max-turns', '1', '--output-format', 'json'], baseEnv);
    const signedReq = vendor.seen.find((s) => s.url === '/v1/chat/completions');
    const expectedSig = signedReq ? crypto.createHmac('sha256', SIGNING_KEY).update(`${signedReq.headers['x-timestamp']}.${signedReq.body}`).digest('hex') : undefined;
    const sigOk = !!signedReq && !('authorization' in signedReq.headers) && signedReq.headers['x-signature'] === expectedSig;
    check(
      'behavior/signed-headers-example: custom transport sends a verifiable HMAC signature with no Authorization header',
      sigOk,
      sigOk ? undefined : `${JSON.stringify(signedReq?.headers)} ${signedOut.err.slice(-200)}`,
    );

    section("Behavioral: a provider plugin's code path (custom auth) sends a session cookie instead of Bearer auth");
    const COOKIE_VALUE = 'test-session-cookie-value';
    await amiHere([
      '--prompt', 'x', '--yolo', '--output-format', 'json',
      '--run-command', '/reload-plugins',
      '--run-command', '/accounts plugin trust session-cookie-example',
      '--run-command', `/accounts set session-cookie-example baseUrl http://127.0.0.1:${vendor.port}/v1`,
      '--run-command', `/accounts login session-cookie-example --key ${COOKIE_VALUE}`,
    ]);
    vendor.seen.length = 0;
    const cookieOut = await runAmi(['--model', 'sub:session-cookie-example/example-model-1', '--prompt', 'say hi', '--max-turns', '1', '--output-format', 'json'], baseEnv);
    const cookieReq = vendor.seen.find((s) => s.url === '/v1/chat/completions');
    const cookieOk = !!cookieReq && !('authorization' in cookieReq.headers) && cookieReq.headers.cookie === `session=${COOKIE_VALUE}`;
    check(
      'behavior/session-cookie-example: custom auth hook sends the stored cookie, no Authorization header',
      cookieOk,
      cookieOk ? undefined : `${JSON.stringify(cookieReq?.headers)} ${cookieOut.err.slice(-200)}`,
    );

    section("Behavioral: a provider plugin's code path reshapes a non-OpenAI request/response/quota shape");
    await amiHere([
      '--prompt', 'x', '--yolo', '--output-format', 'json',
      '--run-command', '/reload-plugins',
      '--run-command', '/accounts plugin trust custom-wire-format-example',
      '--run-command', `/accounts set custom-wire-format-example baseUrl http://127.0.0.1:${vendor.port}/v1`,
      '--run-command', `/accounts set custom-wire-format-example quotaUrl http://127.0.0.1:${vendor.port}/v1/balance`,
      '--run-command', '/accounts login custom-wire-format-example --key test-key',
    ]);
    vendor.seen.length = 0;
    const wireOut = await runAmi(['--model', 'sub:custom-wire-format-example/example-model-1', '--prompt', 'say hi', '--max-turns', '1', '--output-format', 'json'], baseEnv);
    const wireReq = vendor.seen.find((s) => s.url === '/v1/generate');
    let wireReqBody = null;
    try { wireReqBody = JSON.parse(wireReq?.body ?? '{}'); } catch { /* ignore */ }
    const requestOk = !!wireReqBody && Array.isArray(wireReqBody.input) && wireReqBody.input.some((m) => m.role === 'user' && m.text === 'say hi') && !('messages' in wireReqBody);
    check(
      "behavior/custom-wire-format-example: prepare() sends this vendor's own request shape (input[], not messages[])",
      requestOk,
      requestOk ? undefined : `${JSON.stringify(wireReqBody)} ${wireOut.err.slice(-200)}`,
    );
    let wireChatJson = null;
    try { wireChatJson = JSON.parse(wireOut.out); } catch { /* ignore */ }
    check(
      "behavior/custom-wire-format-example: parse() reshapes this vendor's SSE delta/done shape into AMI's neutral text",
      wireChatJson?.response === 'WIRE-FORMAT-TEST-OK',
      wireOut.err.slice(-200),
    );
    const usageOut = await amiHere(['--prompt', 'x', '--yolo', '--output-format', 'json', '--run-command', '/accounts usage custom-wire-format-example']);
    let usageJson = null;
    try { usageJson = JSON.parse(usageOut.out); } catch { /* ignore */ }
    const usageData = usageOut.out.includes('runCommandResults') ? (usageJson?.runCommandResults ?? []).find((r) => r?.data?.action === 'usage')?.data : null;
    const window0 = usageData?.accounts?.[0]?.windows?.[0];
    const quotaOk = usageData?.accounts?.[0]?.plan === 'example-plan' && window0?.name === 'balance' && window0?.usedPercent === 27;
    check(
      "behavior/custom-wire-format-example: custom quota.parser() reshapes this vendor's balance_pct_remaining into AMI's neutral usedPercent",
      quotaOk,
      quotaOk ? undefined : JSON.stringify(usageData),
    );
  } finally {
    vendor.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(proj, { recursive: true, force: true });
  }

  const failedCount = results.filter((r) => !r.ok).length;
  console.log(`\nTOTAL: ${results.length - failedCount}/${results.length} passed`);
  process.exit(failedCount > 0 ? 1 : 0);
}

main();
