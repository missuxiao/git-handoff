import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { save } from '../dist/src/core/checkpoint.js';
import { backup, vaultHistory, vaultList, verifyVault } from '../dist/src/core/vault.js';

async function fixture(t) {
  const root = fs.realpathSync(mkdtempSync(join(tmpdir(), 'vault test ')));
  const repo = join(root, 'project');
  const vault = join(root, 'vault');
  mkdirSync(repo);
  const inherited = Object.entries(process.env).filter(([key]) => /^GIT_/i.test(key));
  for (const [key] of inherited) delete process.env[key];
  Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'none'), GIT_CEILING_DIRECTORIES: root });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
    Object.assign(process.env, Object.fromEntries(inherited));
    rmSync(root, {recursive: true, force: true, maxRetries: 3});
  });
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', windowsHide: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'maintenance.auto', 'false');
  git('config', 'core.autocrlf', 'false');
  const data = Buffer.alloc(128 * 1024, 31);
  for (const name of ['a', 'b']) writeFileSync(join(repo, name), data);
  git('add', '.');
  git('commit', '-qm', 'base');
  writeFileSync(join(repo, 'private-draft'), 'secret');
  const {id} = await save(repo, 'private-label');
  const publish = (key = id) => backup(repo, key, vault, backup(repo, key, vault).token);
  return {root, repo, vault, id, publish};
}

test('backups reuse verified objects across paths, layers and checkpoints and persist no machine-local metadata', async t => {
  const { repo, vault, id, publish } = await fixture(t);
  const plan = backup(repo, id, vault);
  assert.equal(plan.dryRun, true);
  assert.equal(plan.uniqueObjects, 1);
  assert.equal(existsSync(vault), false);
  assert.throws(() => backup(repo, id, vault, 'wrong'));
  assert.equal(existsSync(vault), false);
  const first = publish();
  assert.equal(first.storedObjects, 1);
  assert.match(first.sha256, /^[a-f0-9]{64}$/);
  const bytes = () => new Map(readdirSync(vault).map(f => [f, readFileSync(join(vault, f))]));
  const initial = bytes();
  assert.equal(first.addedBytes, [...initial.values()].reduce((n, file) => n + file.length, 0));
  assert.equal(publish().storedObjects, 0);
  assert.deepEqual(bytes(), initial);
  writeFileSync(join(repo, 'a'), 'next');
  const second = await save(repo);
  const newer = publish(second.id);
  assert.equal(newer.storedObjects, 1);
  assert.equal(newer.reusedObjects, 1);
  assert.equal(newer.addedBytes, [...bytes()].reduce((n, [path, data]) => n + (initial.has(path) ? 0 : data.length), 0));
  for (const [name, old] of initial) assert.deepEqual(readFileSync(join(vault, name)), old);
  for (const buffer of bytes().values()) {
    assert.doesNotMatch(buffer.toString(), /private-draft|private-label|untracked|worktree/);
    assert.equal(buffer.includes(Buffer.from(repo)), false);
  }
  assert.equal(vaultList(vault).length, 2);
  assert.equal(verifyVault(vault, id, first.sha256).verified, true);
  assert.throws(() => verifyVault(vault, id, newer.sha256));
});

test('missing or damaged content never verifies and cannot be replaced silently', async t => {
  const {vault, id, publish} = await fixture(t);
  publish();
  const blob = join(vault, readdirSync(vault).find(name => name.startsWith('blob-')));
  const saved = readFileSync(blob);
  writeFileSync(blob, 'damaged');
  assert.throws(() => verifyVault(vault, id));
  assert.throws(() => publish());
  assert.equal(readFileSync(blob, 'utf8'), 'damaged');
  writeFileSync(blob, saved);
  const moved = blob + '.missing';
  renameSync(blob, moved);
  assert.throws(() => verifyVault(vault, id));
  renameSync(moved, blob);
  const manifest = join(vault, 'point-' + id + '.json');
  const original = readFileSync(manifest);
  writeFileSync(manifest, original.subarray(0, original.length - 1));
  assert.throws(() => verifyVault(vault, id));
  assert.throws(() => publish());
  const record = JSON.parse(original);
  record.snapshot.working[0].path = '../outside';
  record.sha256 = createHash('sha256').update(JSON.stringify({ version: 1, snapshot: record.snapshot, hashes: record.hashes })).digest('hex');
  writeFileSync(manifest, JSON.stringify(record));
  assert.throws(() => verifyVault(vault, id));
});

test('vault refuses repositories, arbitrary folders, aliases and replacement after preview', async t => {
  const {root, repo, vault, id, publish} = await fixture(t);
  const used = join(root, 'personal');
  mkdirSync(used);
  writeFileSync(join(used, 'do-not-modify'), 'mine');
  const alias = join(root, 'alias');
  symlinkSync(used, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const dest of [repo, join(repo, 'vault'), join(repo, '.git', 'x'), used, alias, 'relative']) {
    assert.throws(() => backup(repo, id, dest));
  }
  assert.deepEqual(readdirSync(used), ['do-not-modify']);
  publish();
  const { token } = backup(repo, id, vault);
  renameSync(vault, join(root, 'previous'));
  mkdirSync(vault);
  assert.throws(() => backup(repo, id, vault, token));
  assert.deepEqual(readdirSync(vault), []);
});

test('large manifests are bounded, independently readable and keep the same digest when packed', async t => {
  const { repo, vault, id, publish } = await fixture(t);
  const first = publish();
  for (let i = 0; i < 100; i++) writeFileSync(join(repo, 'detailed-filename-' + i + '.txt'), 'identical');
  execFileSync('git', ['add', '--', 'detailed-filename-*.txt'], { cwd: repo, stdio: 'pipe' });
  const second = await save(repo);
  const written = publish(second.id);
  const path = join(vault, 'point-' + second.id + '.json');
  const packed = readFileSync(path);
  const envelope = JSON.parse(packed);
  assert.equal(envelope.encoding, 'deflate-base64');
  const bytes = Buffer.from(envelope.data, 'base64');
  const raw = inflateSync(bytes);
  assert.equal(envelope.bytes, raw.length);
  assert.ok(packed.length < raw.length / 2);
  assert.equal(JSON.parse(raw).sha256, written.sha256);
  assert.equal(verifyVault(vault, second.id, written.sha256).verified, true);
  for (const malformed of [
    { ...envelope, bytes: 1 }, { ...envelope, bytes: 32 * 1024 * 1024 },
    { ...envelope, data: envelope.data.slice(1) }, { ...envelope, data: envelope.data + '!' },
    { ...envelope, data: Buffer.concat([bytes, Buffer.alloc(1)]).toString('base64') },
    { ...envelope, extra: true },
  ]) {
    writeFileSync(path, JSON.stringify(malformed));
    assert.throws(() => verifyVault(vault, second.id));
    assert.equal(verifyVault(vault, id, first.sha256).verified, true);
  }
  // Unpacked v1 manifests remain usable. Repeating a backup never rewrites them.
  writeFileSync(path, raw);
  assert.equal(verifyVault(vault, second.id, written.sha256).verified, true);
  assert.equal(publish(second.id).addedBytes, 0);
  assert.deepEqual(readFileSync(path), raw);
});

test('a bad manifest does not hide valid file versions, or silently make history look complete', async t => {
  const { repo, vault, id, publish } = await fixture(t);
  publish();
  writeFileSync(join(repo, 'a'), 'new');
  const second = await save(repo);
  publish(second.id);
  writeFileSync(join(vault, 'point-' + second.id + '.json'), 'broken');
  const history = vaultHistory(vault, 'a');
  assert.equal(history.length, 2);
  assert.equal(history[0].id, id);
  assert.equal(history[1].id, second.id);
  assert.equal(history[1].readable, false);
  assert.deepEqual(vaultHistory(vault, 'missing').map(p => p.id), [second.id]);
});

test('verify rejects a late edit to an already scanned backup object', async t => {
  const { vault, id, publish } = await fixture(t);
  publish();
  const blob = join(vault, readdirSync(vault).find(name => name.startsWith('blob-')));
  const manifest = readFileSync(join(vault, 'point-' + id + '.json'));
  const read = fs.readSync;
  let reads = 0;
  fs.readSync = (...args) => {
    const n = read(...args);
    if (args[1].subarray(0, n).equals(manifest) && ++reads === 2) {
      writeFileSync(blob, Buffer.alloc(fs.statSync(blob).size));
      fs.utimesSync(blob, 1, 1);
    }
    return n;
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => verifyVault(vault, id), /Preview changed/);
    assert.equal(reads, 2);
  } finally {
    fs.readSync = read;
    syncBuiltinESMExports();
  }
  assert.throws(() => verifyVault(vault, id));
});

test('offline doctor traces shared damage, preserves partial results and never writes', async t => {
  const {root, repo, vault, id, publish} = await fixture(t);
  publish();
  const blob = join(vault, readdirSync(vault).find(n => n.startsWith('blob-')));
  writeFileSync(join(repo, 'a'), 'new');
  const next = await save(repo);
  publish(next.id);
  const run = (status, ...args) => {
    const p = spawnSync(process.execPath, [fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url)),
      'doctor', '--vault', vault, ...args], {cwd: root, encoding:'utf8', env:{...process.env, PATH:''}});
    assert.equal(p.status, status, p.stderr + p.stdout);
    assert.ok(!p.stdout.includes(root) && !p.stdout.includes('private-'));
    return p.stdout;
  };
  const report = JSON.parse(run(0, '--json', '--file', 'a'));
  assert.equal(report.ok, true);
  assert.equal(report.objects, 2);
  assert.equal(report.logicalBytes, 7 * 128 * 1024 + 3);
  const bytes = () => new Map(readdirSync(vault).map(n => [n, readFileSync(join(vault,n))]));
  assert.equal(report.storedBytes, [...bytes().values()].reduce((sum,b) => sum + b.length,0));
  assert.match(run(0, '--lang', 'zh'), /校验/);
  writeFileSync(blob, 'bad');
  const before = bytes();
  const broken = JSON.parse(run(2, '--json', '--file', 'a'));
  assert.equal(broken.ok, false);
  assert.equal(broken.failedObjects, 1);
  assert.equal(broken.storedBytes, null);
  const partial = broken.points.find(p => p.id === next.id);
  assert.deepEqual(partial.working, {total:2, verified:1, file:'verified'});
  assert.deepEqual(partial.staged, {total:2, verified:0, file:'failed'});
  assert.equal(broken.points.find(p => p.id === id).working.verified, 0);
  assert.deepEqual(bytes(), before);
  writeFileSync(join(vault, 'point-' + id + '.json'), '{}');
  const mixed = JSON.parse(run(2, '--json', '--file', 'missing'));
  assert.equal(mixed.points.find(p => p.id === id).readable, false);
  assert.equal(mixed.points.find(p => p.id === next.id).working.file, 'absent');
  for (const args of [['--file','../escape'],['--confirm','x'],['--vault',vault],['--file','a','--file','b']])
    assert.equal(run(2,...args),'');
});

test('offline doctor never reports an empty or orphan-only vault as healthy', async t => {
  const {vault,id,publish} = await fixture(t);
  publish();
  const { vaultDoctor } = await import('../dist/src/core/vault.js');
  rmSync(join(vault, 'point-' + id + '.json'));
  assert.equal(vaultDoctor(vault).ok, false);
  assert.equal(vaultDoctor(vault).unreferenced, 1);
  rmSync(join(vault, readdirSync(vault).find(n => n.startsWith('blob-'))));
  assert.equal(vaultDoctor(vault).ok, false);
  writeFileSync(join(vault, '.pending-' + 'a'.repeat(32)), 'pending');
  assert.equal(vaultDoctor(vault).unknown, 1);
});

test('offline doctor never trusts a cached content hash for another Git OID', async t => {
  const { vault, id, publish } = await fixture(t);
  publish();
  const { vaultDoctor } = await import('../dist/src/core/vault.js');
  const path = join(vault, 'point-' + id + '.json');
  const record = JSON.parse(readFileSync(path, 'utf8'));
  const entry = record.snapshot.working[1];
  entry.blobOid = '0'.repeat(entry.blobOid.length);
  record.hashes.push(record.hashes[0]);
  const {version, snapshot, hashes} = record;
  record.sha256 = createHash('sha256').update(JSON.stringify({version, snapshot, hashes})).digest('hex');
  writeFileSync(path, JSON.stringify(record));
  const report = vaultDoctor(vault, 'b');
  assert.equal(report.ok, false);
  assert.equal(report.points[0].working.file, 'failed');
  assert.equal(report.points[0].staged.file, 'verified');
});

test('doctor rejects a late pending file during its final inventory', async t => {
  const { vault, publish } = await fixture(t);
  publish();
  const { vaultDoctor } = await import('../dist/src/core/vault.js');
  const original = fs.readdirSync;
  let scans = 0;
  fs.readdirSync = (path, ...args) => {
    const result = original(path, ...args);
    if (path === vault && ++scans === 2) writeFileSync(join(vault, '.pending-' + 'a'.repeat(32)), 'pending');
    return result;
  };
  syncBuiltinESMExports();
  try {
    let error;
    try { vaultDoctor(vault); } catch (e) { error = e; }
    assert.ok(scans >= 2, 'fault must reach the final listing');
    assert.match(error?.message ?? '', /Preview changed/);
  } finally {
    fs.readdirSync = original;
    syncBuiltinESMExports();
  }
});

test('verified history refuses a manifest published after the last directory listing', async t => {
  const { vault, publish } = await fixture(t);
  publish();
  const { verifiedHistory } = await import('../dist/src/core/vault.js');
  const original = fs.readdirSync;
  let scans = 0;
  fs.readdirSync = (path, ...args) => {
    const result = original(path, ...args);
    if (path === vault && ++scans === 2) writeFileSync(join(vault, 'point-' + 'a'.repeat(24) + '.json'), '{}');
    return result;
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => verifiedHistory(vault, 'a'), /Preview changed/);
    assert.ok(scans >= 2);
  } finally {
    fs.readdirSync = original;
    syncBuiltinESMExports();
  }
});
