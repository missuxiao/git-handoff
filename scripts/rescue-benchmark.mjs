// After npm run build: node scripts/rescue-benchmark.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));
const count = 1000;
const size = 1024;
const root = mkdtempSync(join(resolve(tmpdir()), 'handoff-rescue-benchmark-'));
const repo = join(root, 'repo');
const vault = join(root, 'vault');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|PATHEXT|SystemRoot|WINDIR|ComSpec|LANG|LC_ALL)$/i.test(key)));
Object.assign(env, {
  HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root, TEMP: root, TMP: root, TMPDIR: root,
  GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'absent'),
  GIT_CEILING_DIRECTORIES: root, GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'maintenance.auto',
  GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'core.autocrlf', GIT_CONFIG_VALUE_1: 'false',
  GIT_AUTHOR_NAME: 'Benchmark', GIT_COMMITTER_NAME: 'Benchmark',
  GIT_AUTHOR_EMAIL: 'benchmark@example.invalid', GIT_COMMITTER_EMAIL: 'benchmark@example.invalid',
});
const opts = { cwd: repo, env, encoding: 'utf8', stdio: 'pipe', windowsHide: true };
const git = (...args) => execFileSync('git', args, opts).trimEnd();
const expected = new Set();
const manifests = new Set();

function write(name, seed) {
  // Distinct, deterministic bytes without a repeated padding pattern.
  const data = Buffer.alloc(size);
  for (let i = 0; i < size; i += 32) createHash('sha256').update(`${seed}:${i}`).digest().copy(data, i);
  expected.add('blob-' + createHash('sha256').update(data).digest('hex') + '.z');
  writeFileSync(join(repo, name), data);
}

function measure(options, command, ...args) {
  const start = performance.now();
  const result = spawnSync(process.execPath, [cli, command, ...args, '--json'], options);
  const ms = performance.now() - start;
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command}: ${result.stderr}`);
  return { value: JSON.parse(result.stdout), ms };
}

// Count actual files in the flat v1 vault, including the marker and full manifests.
function inventory() {
  const objects = new Set(), metadata = new Set();
  let bytes = 0, objectBytes = 0;
  for (const name of readdirSync(vault)) {
    const stat = lstatSync(join(vault, name));
    assert.ok(stat.isFile());
    bytes += stat.size;
    if (name.startsWith('blob-')) {
      objects.add(name);
      objectBytes += stat.size;
    } else metadata.add(name);
  }
  assert.deepEqual(objects, expected);
  assert.deepEqual(metadata, new Set(['.handoff-vault', ...manifests]));
  return { objects: objects.size, bytes, objectBytes };
}

let previous = { objects: 0, bytes: 0, objectBytes: 0 };
function backup(label, id, added) {
  const args = ['backup', id, '--vault', vault];
  const preview = measure(opts, ...args);
  const plan = preview.value;
  assert.equal(plan.dryRun, true);
  assert.equal(plan.id, id);
  assert.equal(plan.alreadySaved, added === 0);
  assert.ok(plan.token);
  const confirm = measure(opts, ...args, '--confirm', plan.token);
  const result = confirm.value;
  assert.equal(result.id, id);
  assert.equal(result.dryRun, false);
  assert.equal(result.verified, true);
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
  assert.equal(result.workingFiles, count);
  assert.equal(result.stagedFiles, count);
  assert.equal(result.uniqueObjects, expected.size);
  assert.equal(result.uniqueBytes, expected.size * size);
  assert.equal(result.storedObjects, added);
  assert.equal(result.reusedObjects, expected.size - added);
  manifests.add(`point-${id}.json`);
  const now = inventory();
  assert.equal(now.objects - previous.objects, added);
  if (!added) assert.deepEqual(now, previous);
  const growth = now.bytes - previous.bytes;
  assert.equal(result.addedBytes, growth);
  const payload = now.objectBytes - previous.objectBytes;
  console.log(`${label}: objects +${added}, reused ${result.reusedObjects} | vault +${growth} B ` +
    `(${payload} packed + ${growth - payload} metadata), total ${now.bytes} B`);
  const total = preview.ms + confirm.ms;
  console.log(`  backup: preview ${preview.ms.toFixed(1)} ms + confirm ${confirm.ms.toFixed(1)} ms = ${total.toFixed(1)} ms`);
  previous = now;
  return result;
}

try {
  mkdirSync(repo);
  git('init', '-q', '-b', 'main', '--template=');
  console.log(`${process.platform} ${release()} ${process.arch} | ${cpus()[0]?.model ?? 'unknown CPU'} | Node ${process.version} | ${git('--version')}`);
  console.log(`${count} distinct tracked files × ${size} B. Identical layers, then one working-only edit, then the same backup again.`);
  for (let i = 0; i < count; i++) write(`${i}.bin`, i);
  git('add', '--', '.');
  git('commit', '-qm', 'Synthetic files');
  assert.equal(git('status', '--porcelain=v1', '-z'), '');
  const a = measure(opts, 'save', 'first');
  assert.equal(a.value.oid, a.value.indexOid);
  const first = backup('First', a.value.id, count);
  write('0.bin', count);
  assert.equal(git('status', '--porcelain=v1', '-z'), ' M 0.bin\0');
  const b = measure(opts, 'save', 'second');
  assert.notEqual(b.value.id, first.id);
  assert.notEqual(b.value.oid, b.value.indexOid);
  const second = backup('Second', b.value.id, 1);
  assert.equal(backup('Repeat second', second.id, 0).sha256, second.sha256);
  assert.equal(git('status', '--porcelain=v1', '-z'), ' M 0.bin\0');
  console.log(`save: first ${a.ms.toFixed(1)} ms, second ${b.ms.toFixed(1)} ms`);

  const offline = { ...opts, cwd: root, env: { ...env } };
  for (const key of Object.keys(offline.env)) if (/^path$/i.test(key)) delete offline.env[key];
  offline.env.PATH = join(root, 'empty-path');
  mkdirSync(offline.env.PATH);
  assert.equal(spawnSync('git', ['--version'], offline).error?.code, 'ENOENT');
  for (const point of [first, second]) {
    const { value, ms } = measure(offline, 'verify', point.id, '--vault', vault, '--expect', point.sha256);
    assert.equal(value.verified, true);
    assert.equal(value.id, point.id);
    assert.equal(value.sha256, point.sha256);
    console.log(`Offline verify (${point === first ? 'first' : 'second'}): OK, ${ms.toFixed(1)} ms`);
  }
  console.log('Logical file lengths, not allocated disk blocks. Synthetic data, not a real-world compression ratio.');
  console.log('Single run, warm caches possible. Times include CLI startup and Git where needed, not setup or inventory.');
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
