#!/usr/bin/env node
// Runs this repo's unit + functional suites under Node's native
// --experimental-test-coverage and gates on exact (non-truncated) line/branch/
// function percentages — never Node's own --test-coverage-lines/-branches/
// -functions CLI flags, which truncate a threshold to a whole number (so e.g.
// 98.99% would pass a `99` floor). This repo has no TypeScript and no esbuild/
// tsx transform in the way (every real source file is plain CommonJS), so the
// measured numbers are the real executed lines/branches — unlike the ui repo's
// core/common/cli layers, no ESM-harness workaround is needed here.
//
// Usage: node scripts/coverage-check.mjs [--floor N]
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const floorFlagIdx = args.indexOf('--floor');
const FLOOR = floorFlagIdx !== -1 ? Number(args[floorFlagIdx + 1]) : 99;

const result = spawnSync(
  process.execPath,
  [
    '--test',
    '--experimental-test-coverage',
    '--test-coverage-include=providers/**/*.cjs',
    'test/unit',
    'test/functional',
  ],
  { cwd: REPO_ROOT, encoding: 'utf8', shell: false },
);

const output = `${result.stdout || ''}\n${result.stderr || ''}`;
process.stdout.write(output);

if (result.status !== 0) {
  console.error(`\n❌ Test run failed (exit ${result.status}) — see failures above.`);
  process.exit(1);
}

const m = output.match(/all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|/);
if (!m) {
  console.error('\n❌ Could not find the "all files" coverage summary line in test output.');
  process.exit(2);
}
const [lines, branches, functions] = m.slice(1, 4).map(Number);
const unmet = [];
if (lines < FLOOR) unmet.push(`lines ${lines.toFixed(2)} < ${FLOOR}`);
if (branches < FLOOR) unmet.push(`branches ${branches.toFixed(2)} < ${FLOOR}`);
if (functions < FLOOR) unmet.push(`functions ${functions.toFixed(2)} < ${FLOOR}`);

if (unmet.length > 0) {
  console.error(`\n❌ Coverage floor not met (floor ${FLOOR}): ${unmet.join(', ')}`);
  process.exit(1);
}
console.log(`\n✅ Coverage floor met (floor ${FLOOR}): lines ${lines.toFixed(2)}, branches ${branches.toFixed(2)}, functions ${functions.toFixed(2)}`);
