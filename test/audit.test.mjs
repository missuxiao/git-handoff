import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { audit, checkOutput, encodeReceipt, treeHash } from '../dist/src/core/receipt.js';
import { sha256 } from '../dist/src/core/snapshot.js';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'handoff audit '));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, { GIT_CONFIG_GLOBAL: join(root, 'none'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: root });
  const opts = { cwd, env, encoding: 'utf8', stdio: 'pipe' };
  const ok = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--json'], opts));
  const fail = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args, '--json'], opts);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(result.stdout, '');
    assert.ok(JSON.parse(result.stderr).error);
  };
  const git = (...args) => execFileSync('git', args, opts);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'maintenance.auto', 'false');
  mkdirSync(join(cwd, 'dir'));
  writeFileSync(join(cwd, 'dir', '文件.txt'), 'initial');
  git('add', '.');
  git('commit', '-qm', 'base');
  writeFileSync(join(cwd, 'dir', '文件.txt'), 'private-content');
  const { id } = ok('save', 'private-label');
  return {root, cwd, ok, fail, id};
}

test('a receipt lets audit validate ordinary copies and trees without writing or revealing machine-local paths', t => {
  const { root, cwd, ok, fail, id } = fixture(t);
  for (const tree of [false, true]) {
    const out = join(root, tree ? 'copy' : 'copy.txt');
    const args = ['recover', id, '--layer', 'working', '--out', out, ...(tree ? ['--tree'] : ['--file', 'dir/文件.txt'])];
    const plan = ok(...args);
    assert.equal(existsSync(out + '.handoff.json'), false);
    const copy = ok(...args, '--confirm', plan.token);
    const receipt = readFileSync(out + '.handoff.json', 'utf8');
    assert.equal(receipt.includes(cwd), false);
    assert.doesNotMatch(receipt, /private-label|private-content|文件\.txt/);
    assert.match(copy.receiptSha256, /^[a-f0-9]{64}$/);
    const audit = ['audit', '--out', out];
    assert.equal(ok(...audit, '--expect', copy.receiptSha256).verified, true);
    fail(...audit, '--expect', 'a'.repeat(64));
    const target = tree ? join(out, 'dir', '文件.txt') : out;
    writeFileSync(target, 'PRIVATE-content');
    fail(...audit);
    assert.equal(readFileSync(target, 'utf8'), 'PRIVATE-content');
    writeFileSync(target, 'private-content');
    if (tree) {
      writeFileSync(join(out, 'extra'), 'new');
      fail(...audit);
      rmSync(join(out, 'extra'));
      symlinkSync(cwd, join(out, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
      fail(...audit);
    } else {
      writeFileSync(out + '.handoff.json', receipt.replace(id, 'f'.repeat(24)));
      fail(...audit);
    }
  }
});

test('pre-existing or newly occupied receipt names block export before any file is written', t => {
  const { root, ok, fail, id } = fixture(t);
  const out = join(root, 'reserved');
  const args = ['recover', id, '--layer', 'working', '--tree', '--out', out];
  const {token} = ok(...args);
  writeFileSync(out + '.handoff.json', 'personal');
  fail(...args, '--confirm', token);
  fail(...args);
  assert.equal(existsSync(out), false);
  assert.equal(readFileSync(out + '.handoff.json', 'utf8'), 'personal');
});

test('malformed or cross-command rescue options never fall through to save or a writer', t => {
  const {root, ok, fail, id} = fixture(t);
  const vault = join(root, 'vault');
  const out = join(root, 'result');
  const base = ['recover', id, '--out', out, '--layer', 'working'];
  for (const args of [
    ['save', '--vault', vault], ['save', '--expect', 'bad'], ['save', '--tree'],
    ['list', '--vault', vault, '--confirm', 'wrong'], ['verify', id, '--vault', vault, '--tree'],
    ['backup', id, '--vault', vault, '--vault', vault], ['backup', id, '--vault', vault, '--out', out],
    [...base, '--tree', '--tree'], [...base, '--tree', '--file', 'dir/文件.txt'], [...base, '--tree', '--vault', ''],
    [...base, '--tree', '--expect', 'bad'], [...base], ['audit', '--out', out, '--confirm', 'no'],
  ]) fail(...args);
  assert.equal(ok('list').length, 1);
  assert.equal(existsSync(vault) || existsSync(out), false);
});

test('a same-size edit to an already scanned subtree invalidates the whole audit', t => {
  const out = mkdtempSync(join(tmpdir(), 'handoff audit race '));
  t.after(() => rmSync(out, { recursive: true, force: true, maxRetries: 3 }));
  mkdirSync(join(out, 'a'));
  const early = join(out, 'a', 'first');
  writeFileSync(early, 'good');
  writeFileSync(join(out, 'last'), 'last');
  const receipt = { kind: 'tree', files: 2, bytes: 8, sha256: treeHash([
    { path: 'a/first', bytes: 4, sha256: sha256('good') },
    { path: 'last', bytes: 4, sha256: sha256('last') },
  ]) };
  checkOutput(out, receipt);
  let hit = false;
  const read = fs.readSync;
  fs.readSync = (...args) => {
    const n = read(...args);
    if (!hit && args[1].toString('utf8', 0, n) === 'last') {
      hit = true;
      writeFileSync(early, 'evil');
      fs.utimesSync(early, 1, 1); // deterministic even with a coarse timestamp clock
    }
    return n;
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => checkOutput(out, receipt), /does not match/);
    assert.ok(hit);
    assert.equal(readFileSync(early, 'utf8'), 'evil');
  } finally {
    fs.readSync = read;
    syncBuiltinESMExports();
  }
});

for (const target of ['copy', 'receipt']) test('audit rejects a late edit to the ' + target, t => {
  const dir = mkdtempSync(join(tmpdir(), 'handoff late edit '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const out = join(fs.realpathSync(dir), 'one');
  const at = new Date(0).toISOString();
  const receipt = encodeReceipt({ version: 1, id: 'f'.repeat(24), layer: 'working', kind: 'file',
    createdAt: at, exportedAt: at, sourceSha256: sha256('source'), files: 1, bytes: 4, sha256: sha256('good') });
  writeFileSync(out, 'good');
  writeFileSync(out + '.handoff.json', receipt.data);
  assert.ok(audit(out, receipt.receiptSha256).verified);
  let reads = 0, hit = false;
  const stat = fs.lstatSync;
  fs.lstatSync = (path, opts) => {
    if (!hit && target === 'receipt' && reads === 2 && path === out && opts?.bigint) {
      hit = true;
      fs.unlinkSync(out + '.handoff.json');
    }
    return stat(path, opts);
  };
  const read = fs.readSync;
  fs.readSync = (...args) => {
    const n = read(...args);
    if (args[1].subarray(0, n).equals(receipt.data) && ++reads === 2 && target === 'copy') {
      hit = true;
      writeFileSync(out, 'evil');
      fs.utimesSync(out, 1, 1);
    }
    return n;
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => audit(out, receipt.receiptSha256), /does not match/);
    assert.equal(reads, 2);
    assert.ok(hit);
  } finally {
    fs.lstatSync = stat;
    fs.readSync = read;
    syncBuiltinESMExports();
  }
});

test('audit rejects a tree split across canonically equivalent directories', t => {
  const out = mkdtempSync(join(tmpdir(), 'handoff audit NFC '));
  t.after(() => rmSync(out, { recursive: true, force: true, maxRetries: 3 }));
  const first = join(out, 'é');
  const second = join(out, 'e\u0301');
  mkdirSync(first);
  if (existsSync(second)) return t.skip('filesystem aliases NFC and NFD');
  for (const name of ['a', 'b']) writeFileSync(join(first, name), name);
  const receipt = { kind: 'tree', files: 2, bytes: 2, sha256: treeHash(
    ['a', 'b'].map(name => ({ path: 'é/' + name, bytes: 1, sha256: sha256(name) })),
  ) };
  checkOutput(out, receipt);
  mkdirSync(second);
  fs.renameSync(join(first, 'b'), join(second, 'b'));
  assert.throws(() => checkOutput(out, receipt), /does not match/);
});
