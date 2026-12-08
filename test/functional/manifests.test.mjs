// Functional tests: validate the STRUCTURE of every bundle in this catalog —
// plugin.json manifests, TOML commands, hooks.json, SKILL.md/agent .md
// frontmatter, and marketplace.json's own consistency with the bundles it
// lists. No `ami` binary spawn (that's test/run.mjs's job — the real e2e
// proof) and no import from core/ or common/ (this repo's own CI checks out
// only this repo, so these checks are hand-rolled and deliberately minimal).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const REPO_ROOT = path.dirname(path.dirname(path.dirname(url.fileURLToPath(import.meta.url))));

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf-8'));
}

// Every directory anywhere under the repo that itself contains a
// `.ami-plugin/plugin.json` is one bundle — discovered the same way
// test/run.mjs discovers catalog entries (dynamically, not a hardcoded list).
function discoverBundleDirs() {
  const found = [];
  const topDirs = ['agents', 'commands', 'examples', 'hooks', 'providers', 'skills'];
  for (const top of topDirs) {
    const topPath = path.join(REPO_ROOT, top);
    if (!fs.existsSync(topPath)) continue;
    for (const entry of fs.readdirSync(topPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const bundleDir = path.join(top, entry.name);
      if (fs.existsSync(path.join(REPO_ROOT, bundleDir, '.ami-plugin', 'plugin.json'))) {
        found.push(bundleDir);
      }
    }
  }
  return found.sort();
}

// Minimal YAML-frontmatter reader: good enough for `key: value` and
// `key: >-` folded-scalar lines (does not need full YAML — just presence +
// non-emptiness of a handful of known keys).
function readFrontmatter(mdPath) {
  const src = fs.readFileSync(mdPath, 'utf-8');
  const match = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  assert.ok(match, `${mdPath} must start with a --- frontmatter block`);
  const fm = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2];
  }
  return fm;
}

// Minimal TOML reader for AMI's command files: only `key = "value"` and
// `key = """multi-line"""` pairs are used here (see AGENTS.md's Plugin
// Bundles section) — no tables, no arrays, so a line-oriented reader suffices.
function readSimpleToml(tomlPath) {
  const src = fs.readFileSync(tomlPath, 'utf-8');
  const out = {};
  const tripleRe = /^([A-Za-z_-]+)\s*=\s*"""([\s\S]*?)"""\s*$/gm;
  let rest = src;
  let m;
  while ((m = tripleRe.exec(src))) {
    out[m[1]] = m[2];
    rest = rest.replace(m[0], '');
  }
  for (const line of rest.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_-]+)\s*=\s*"([^"]*)"\s*$/);
    if (kv) out[kv[1]] = kv[2];
  }
  return out;
}

const BUNDLE_DIRS = discoverBundleDirs();

describe('bundle discovery', () => {
  it('discovers every bundle listed in .ami-plugin/marketplace.json, and no others', () => {
    const marketplace = readJson('.ami-plugin/marketplace.json');
    const marketplaceSources = marketplace.plugins
      .map((p) => p.source.replace(/^\.\//, ''))
      .sort();
    assert.deepEqual(BUNDLE_DIRS, marketplaceSources);
  });

  it('found at least one bundle of each contribution-point kind', () => {
    const tops = new Set(BUNDLE_DIRS.map((d) => d.split('/')[0]));
    for (const kind of ['agents', 'commands', 'examples', 'hooks', 'providers', 'skills']) {
      assert.ok(tops.has(kind), `expected at least one bundle under ${kind}/`);
    }
  });
});

describe('every bundle .ami-plugin/plugin.json', () => {
  for (const bundleDir of BUNDLE_DIRS) {
    it(`${bundleDir}: has a well-formed manifest`, () => {
      const manifest = readJson(path.join(bundleDir, '.ami-plugin', 'plugin.json'));
      assert.equal(typeof manifest.name, 'string');
      assert.ok(manifest.name.length > 0);
      assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
      assert.equal(typeof manifest.description, 'string');
      assert.ok(manifest.description.length > 0, `${bundleDir}: description must not be empty`);
    });

    it(`${bundleDir}: manifest name matches its own directory's basename`, () => {
      const manifest = readJson(path.join(bundleDir, '.ami-plugin', 'plugin.json'));
      assert.equal(manifest.name, path.basename(bundleDir));
    });
  }
});

describe('marketplace.json entries', () => {
  const marketplace = readJson('.ami-plugin/marketplace.json');

  it('is valid JSON with a non-empty plugins[] array', () => {
    assert.ok(Array.isArray(marketplace.plugins));
    assert.ok(marketplace.plugins.length > 0);
  });

  for (const entry of readJson('.ami-plugin/marketplace.json').plugins) {
    it(`${entry.name}: source path resolves to a real bundle whose own manifest name matches`, () => {
      const sourceRel = entry.source.replace(/^\.\//, '');
      const manifestPath = path.join(REPO_ROOT, sourceRel, '.ami-plugin', 'plugin.json');
      assert.ok(fs.existsSync(manifestPath), `${entry.source} has no .ami-plugin/plugin.json`);
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      assert.equal(manifest.name, entry.name);
    });

    it(`${entry.name}: has a non-empty description, category and at least one tag`, () => {
      assert.ok(entry.description && entry.description.length > 0);
      assert.ok(entry.category && entry.category.length > 0);
      assert.ok(Array.isArray(entry.tags) && entry.tags.length > 0);
    });
  }
});

describe('provider bundles (accounts contribution point)', () => {
  const providerDirs = BUNDLE_DIRS.filter((d) => d.startsWith('providers/'));

  it('found every provider bundle under providers/', () => {
    assert.ok(providerDirs.length >= 5);
  });

  // mock-test-vendor deliberately points at a loopback mock HTTP server (its
  // whole purpose, per its own description, is driving a REAL provider through
  // the full engine in a test) — every other provider targets the fictional
  // api.example.com vendor (see the "NEVER a real vendor" rule in ui/AGENTS.md).
  const LOOPBACK_BASE_URL_BUNDLES = new Set(['providers/mock-test-vendor']);

  for (const bundleDir of providerDirs) {
    it(`${bundleDir}: declares a well-formed accounts.providers[] entry`, () => {
      const manifest = readJson(path.join(bundleDir, '.ami-plugin', 'plugin.json'));
      assert.equal(manifest.accounts.apiVersion, 1);
      assert.ok(Array.isArray(manifest.accounts.providers));
      assert.ok(manifest.accounts.providers.length >= 1);
      for (const p of manifest.accounts.providers) {
        assert.equal(typeof p.id, 'string');
        assert.equal(typeof p.label, 'string');
        assert.equal(typeof p.transport, 'string');
        assert.equal(typeof p.auth, 'string');
        assert.equal(typeof p.settings.baseUrl, 'string');
        const urlOk = LOOPBACK_BASE_URL_BUNDLES.has(bundleDir)
          ? /^http:\/\/127\.0\.0\.1:\d+/.test(p.settings.baseUrl)
          : /^https:\/\//.test(p.settings.baseUrl);
        assert.ok(urlOk, `${bundleDir}: unexpected baseUrl shape: ${p.settings.baseUrl}`);
        assert.ok(Array.isArray(p.models) && p.models.length >= 1);
      }
    });

    it(`${bundleDir}: never points settings.baseUrl at a real-looking vendor domain`, () => {
      const manifest = readJson(path.join(bundleDir, '.ami-plugin', 'plugin.json'));
      for (const p of manifest.accounts.providers) {
        const expected = LOOPBACK_BASE_URL_BUNDLES.has(bundleDir) ? /^http:\/\/127\.0\.0\.1:/ : /api\.example\.com/;
        assert.match(p.settings.baseUrl, expected, `${bundleDir}: ${p.settings.baseUrl} is neither the fictional example.com vendor nor a loopback mock`);
      }
    });
  }

  it('every provider bundle declaring a "code" entry (transport.cjs) has that file, and it loads cleanly', async () => {
    for (const bundleDir of providerDirs) {
      const manifest = readJson(path.join(bundleDir, '.ami-plugin', 'plugin.json'));
      const entry = manifest.accounts.entry;
      if (!entry) continue; // declarative-only provider (example-openai-compat, mock-test-vendor)
      const entryPath = path.join(REPO_ROOT, bundleDir, entry);
      assert.ok(fs.existsSync(entryPath), `${bundleDir}: accounts.entry '${entry}' does not exist`);
      const mod = (await import(url.pathToFileURL(entryPath).href)).default;
      assert.ok(mod.providers, `${bundleDir}/${entry}: must export { providers: {...} }`);
      for (const p of manifest.accounts.providers) {
        assert.ok(mod.providers[p.id], `${bundleDir}/${entry}: no code export for provider id '${p.id}'`);
      }
    }
  });
});

describe('command bundles (commands/*.toml)', () => {
  const commandDirs = BUNDLE_DIRS.filter((d) => d.startsWith('commands/') || d === 'examples/composite-example');

  it('found every command bundle', () => {
    assert.ok(commandDirs.length >= 2);
  });

  function tomlFilesOf(bundleDir) {
    const commandsDir = path.join(REPO_ROOT, bundleDir, 'commands');
    if (!fs.existsSync(commandsDir)) return [];
    return fs.readdirSync(commandsDir).filter((f) => f.endsWith('.toml')).map((f) => path.join(bundleDir, 'commands', f));
  }

  for (const bundleDir of commandDirs) {
    for (const tomlPath of tomlFilesOf(bundleDir)) {
      it(`${tomlPath}: has a non-empty description and prompt`, () => {
        const parsed = readSimpleToml(path.join(REPO_ROOT, tomlPath));
        assert.equal(typeof parsed.description, 'string');
        assert.ok(parsed.description.length > 0);
        assert.equal(typeof parsed.prompt, 'string');
        assert.ok(parsed.prompt.length > 0);
      });
    }
  }
});

describe('hook bundles (hooks.json)', () => {
  const KNOWN_EVENTS = new Set([
    'PreToolUse', 'PostToolUse', 'SessionStart', 'SessionEnd', 'Stop',
    'SubagentStart', 'SubagentStop', 'UserPromptSubmit', 'Notification',
    'PreCompact',
  ]);
  const hookDirs = BUNDLE_DIRS.filter((d) => d.startsWith('hooks/') || d === 'examples/composite-example');

  it('found every hook bundle', () => {
    assert.ok(hookDirs.length >= 2);
  });

  for (const bundleDir of hookDirs) {
    const hooksPath = path.join(REPO_ROOT, bundleDir, 'hooks.json');
    if (!fs.existsSync(hooksPath)) continue;
    it(`${bundleDir}/hooks.json: every event key is a known hook event with non-empty commands`, () => {
      const hooks = JSON.parse(fs.readFileSync(hooksPath, 'utf-8'));
      assert.ok(Object.keys(hooks).length > 0, `${bundleDir}/hooks.json declares no events`);
      for (const [event, entries] of Object.entries(hooks)) {
        assert.ok(KNOWN_EVENTS.has(event), `${bundleDir}/hooks.json: unknown hook event '${event}'`);
        assert.ok(Array.isArray(entries) && entries.length > 0);
        for (const entry of entries) {
          assert.ok(Array.isArray(entry.hooks) && entry.hooks.length > 0);
          for (const h of entry.hooks) {
            assert.equal(h.type, 'command');
            assert.equal(typeof h.command, 'string');
            assert.ok(h.command.length > 0);
          }
        }
      }
    });
  }
});

describe('skill bundles (SKILL.md frontmatter)', () => {
  const skillMdFiles = [];
  for (const bundleDir of BUNDLE_DIRS) {
    const skillsRoot = path.join(REPO_ROOT, bundleDir, 'skills');
    if (!fs.existsSync(skillsRoot)) continue;
    for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillMd = path.join(skillsRoot, entry.name, 'SKILL.md');
      if (fs.existsSync(skillMd)) skillMdFiles.push(skillMd);
    }
  }

  it('found at least one SKILL.md', () => {
    assert.ok(skillMdFiles.length >= 2);
  });

  for (const skillMd of skillMdFiles) {
    it(`${path.relative(REPO_ROOT, skillMd)}: frontmatter has a non-empty name and description`, () => {
      const fm = readFrontmatter(skillMd);
      assert.ok(fm.name && fm.name.length > 0);
      assert.ok(fm.description && fm.description.length > 0);
    });
  }
});

describe('agent bundles (agent .md frontmatter)', () => {
  const agentMdFiles = [];
  for (const bundleDir of BUNDLE_DIRS) {
    const agentsRoot = path.join(REPO_ROOT, bundleDir, 'agents');
    if (!fs.existsSync(agentsRoot)) continue;
    for (const f of fs.readdirSync(agentsRoot)) {
      if (f.endsWith('.md')) agentMdFiles.push(path.join(agentsRoot, f));
    }
  }

  it('found at least one agent .md', () => {
    assert.ok(agentMdFiles.length >= 2);
  });

  for (const agentMd of agentMdFiles) {
    it(`${path.relative(REPO_ROOT, agentMd)}: frontmatter has a non-empty name and description`, () => {
      const fm = readFrontmatter(agentMd);
      assert.ok(fm.name && fm.name.length > 0);
      assert.ok(fm.description && fm.description.length > 0);
    });
  }

  it('restricted-tools-agent declares a non-empty tools allowlist (never an empty list)', () => {
    const fm = readFrontmatter(path.join(REPO_ROOT, 'agents/restricted-tools-agent/agents/restricted-tools-agent.md'));
    assert.ok(fm.tools && fm.tools.length > 0);
    assert.notEqual(fm.tools.replace(/\s/g, ''), '[]');
  });
});
