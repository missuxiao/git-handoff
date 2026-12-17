// After npm run build: node scripts/benchmark.mjs [tracked-file-count]
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [size = '1000', ...extra] = process.argv.slice(2);
const count = Number(size);
if (extra.length || !/^\d+$/.test(size) || count < 2 || count > 10000) {
  console.error('Usage: node scripts/benchmark.mjs [tracked-file-count: 2..10000]');
  process.exit(2);
}

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), 'handoff-benchmark-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
env.GIT_CONFIG_NOSYSTEM = '1';
env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
env.GIT_CEILING_DIRECTORIES = tmpdir();
const opts = { cwd, env, encoding: 'utf8', stdio: 'pipe', windowsHide: true };
const git = (...args) => execFileSync('git', args, opts).trimEnd();
const write = (file, text) => writeFileSync(join(cwd, file), text);
const samples = { save: [], diff: [], check: [] };

function measure(command, ...args) {
  const start = performance.now();
  const result = spawnSync(process.execPath, [cli, command, ...args, '--json'], opts);
  samples[command].push(performance.now() - start);
  if (result.error) throw result.error;
  assert.equal(result.status, command === 'check' ? 1 : 0, `${command}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

try {
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Benchmark');
  git('config', 'user.email', 'benchmark@example.invalid');
  git('config', 'core.autocrlf', 'false');
  console.log(`${process.platform} ${release()} ${process.arch} | ${cpus()[0]?.model ?? 'unknown CPU'} | Node ${process.version} | ${git('--version')}`);
  console.log(`${count} small tracked files; one staged + unstaged draft, then edits to that draft and one out-of-scope file.`);
  for (let i = 0; i < count; i++) write(`${i}.txt`, `initial ${i}\n`);
  git('add', '--', '.');
  git('commit', '-qm', 'Initial files');

  const draft = '0.txt';
  const outside = '1.txt';
  write(draft, 'staged\n');
  git('add', '--', draft);
  for (let round = 1; round <= 3; round++) {
    write(draft, 'unfinished draft\n');
    write(outside, 'initial 1\n');
    const point = measure('save', `round-${round}`, '--scope', draft);
    assert.ok(point.id);
    write(draft, 'revised after handoff\n');
    write(outside, 'outside the task\n');
    const delta = measure('diff', point.id);
    assert.deepEqual(delta.staged, []);
    assert.deepEqual(delta.working.map(change => change.path).sort(), [draft, outside]);
    assert.deepEqual(delta.overlapPaths, [draft]);
    const report = measure('check', point.id);
    assert.equal(report.files, 2);
    assert.deepEqual(report.outOfScopePaths, [outside]);
    assert.equal(git('show', `:${draft}`), 'staged');
  }

  for (const [command, times] of Object.entries(samples)) {
    const median = times.toSorted((a, b) => a - b)[1];
    console.log(`${command} --json (ms): ${times.map(t => t.toFixed(1)).join(', ')} | median ${median.toFixed(1)}`);
  }
  console.log('Wall time includes CLI startup and Git, excludes setup, fixture edits and assertions.');
  console.log('Three rounds in one temporary repo; caches not cleared, checkpoints accumulate. Not representative of large blobs or many edits.');
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
}
