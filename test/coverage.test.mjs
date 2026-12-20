import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { coverage } from '../dist/src/core/coverage.js';
import { save } from '../dist/src/core/checkpoint.js';
import { backup, verifyVault } from '../dist/src/core/vault.js';

const digest = value => createHash('sha256').update(value).digest('hex');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'coverage '));
  const repo = join(root, 'private-project');
  const vault = join(root, 'private-vault');
  const inherited = Object.entries(process.env).filter(([key]) => /^GIT_/i.test(key));
  for (const [key] of inherited) delete process.env[key];
  Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'none'), GIT_CEILING_DIRECTORIES: root });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
    Object.assign(process.env, Object.fromEntries(inherited));
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  const write = (path, value) => writeFileSync(join(repo, path), value);
  write('tracked', 'base');
  write('.gitignore', '*.ignored\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const publish = id => backup(repo, id, vault, backup(repo, id, vault).token);
  return { repo, vault, git, write, publish };
}

test('coverage reports only IDs and current untracked count across branch changes, without modifying state', async t => {
  const { repo, vault, git, write, publish } = fixture(t);
  assert.deepEqual(coverage(repo), { points: [], checked: false, untracked: 0 });
  write('tracked', 'personal');
  git('stash', 'push', '-qm', 'personal');
  write('tracked', 'index');
  git('add', 'tracked');
  write('tracked', 'work');
  const { id, shortId } = await save(repo, 'private-label');
  publish(id);
  git('switch', '-qc', 'next');
  mkdirSync(join(repo, 'nested'));
  write('nested/private-draft', 'secret');
  write('other', 'secret');
  write('excluded.ignored', 'ignore');
  const state = () => [
    git('rev-parse', 'HEAD'), git('stash', 'list'), git('show-ref'), readFileSync(join(repo, '.git/index')),
    ...['tracked', 'nested/private-draft', 'other', 'excluded.ignored'].map(path => readFileSync(join(repo, path))),
    readdirSync(vault).map(name => [name, readFileSync(join(vault, name))]),
  ];
  const before = state();
  assert.deepEqual(coverage(join(repo, 'nested')), { checked: false, untracked: 2, points: [{ id, shortId, status: 'unchecked' }] });
  assert.deepEqual(coverage(repo, vault), { checked: true, untracked: 2, points: [{ id, shortId, status: 'verified' }] });
  assert.deepEqual(state(), before);
  assert.throws(() => coverage(repo, join(repo, 'private-folder')), error => !error.message.includes('private'));
  assert.throws(() => coverage(repo, ''));
});

test('coverage checks both layers and rejects internally valid substitutes, foreign IDs and broken records', async t => {
  const { repo, vault, git, write, publish } = fixture(t);
  const other = await save(repo);
  publish(other.id);
  write('tracked', 'index');
  git('add', 'tracked');
  write('tracked', 'work');
  const { id } = await save(repo);
  const status = () => {
    const { points } = coverage(repo, vault);
    assert.equal(points.length, 2);
    assert.equal(points.find(p => p.id === other.id).status, 'verified');
    return points.find(p => p.id === id).status;
  };
  assert.equal(status(), 'missing');
  publish(id);
  for (const layer of ['index', 'work']) {
    const blob = join(vault, 'blob-' + digest(layer) + '.z');
    const saved = readFileSync(blob);
    writeFileSync(blob, 'damaged');
    assert.equal(status(), 'failed');
    writeFileSync(blob, saved);
  }
  const shared = join(vault, 'blob-' + digest('*.ignored\n') + '.z');
  const saved = readFileSync(shared);
  writeFileSync(shared, 'broken');
  assert.deepEqual(coverage(repo, vault).points.map(p => p.status), ['failed', 'failed']);
  writeFileSync(shared, saved);
  const file = join(vault, 'point-' + id + '.json');
  const { snapshot, hashes } = JSON.parse(readFileSync(file));
  function replace(path) {
    const body = { version: 1, snapshot, hashes };
    writeFileSync(path, JSON.stringify({ ...body, sha256: digest(JSON.stringify(body)) }));
    assert.equal(verifyVault(vault, snapshot.id).verified, true);
  }
  snapshot.staged.find(entry => entry.path === 'tracked').mode = '100755';
  replace(file);
  assert.equal(status(), 'failed');
  writeFileSync(file, '{}');
  assert.equal(status(), 'failed');
  snapshot.id = (id[0] === 'a' ? 'b' : 'a') + id.slice(1);
  const foreign = join(vault, 'point-' + snapshot.id + '.json');
  renameSync(file, foreign);
  replace(foreign);
  assert.equal(status(), 'missing');
});

test('coverage refuses a partial inventory even if Git exits zero with a warning', t => {
  const { repo } = fixture(t);
  const spawn = childProcess.spawnSync;
  let injected = false;
  try {
    childProcess.spawnSync = (file, args, options) => {
      if (file === 'git' && args.includes('--others')) {
        injected = true;
        return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.from('cannot read private-folder') };
      }
      return spawn(file, args, options);
    };
    syncBuiltinESMExports();
    assert.throws(() => coverage(repo), e => !e.message.includes('private-folder'));
    assert.equal(injected, true);
  } finally {
    childProcess.spawnSync = spawn;
    syncBuiltinESMExports();
  }
});

test('coverage refuses changes to a verified blob during the untracked scan', async t => {
  const { repo, vault, publish } = fixture(t);
  publish((await save(repo)).id);
  const blob = join(vault, 'blob-' + digest('base') + '.z');
  const spawn = childProcess.spawnSync;
  let injected = false;
  try {
    childProcess.spawnSync = (cmd, args, opts) => {
      const result = spawn(cmd, args, opts);
      if (cmd === 'git' && args.includes('--others')) {
        writeFileSync(blob, 'damaged');
        injected = true;
      }
      return result;
    };
    syncBuiltinESMExports();
    assert.throws(() => coverage(repo, vault), /Cannot inspect coverage/);
    assert.ok(injected);
  } finally {
    childProcess.spawnSync = spawn;
    syncBuiltinESMExports();
  }
});

test('coverage refuses a tracked file moved out of the index during the untracked scan', async t => {
  const { repo, git, vault, publish } = fixture(t);
  publish((await save(repo)).id);
  const spawn = childProcess.spawnSync;
  let injected = false;
  try {
    childProcess.spawnSync = (cmd, args, opts) => {
      const result = spawn(cmd, args, opts);
      if (!injected && cmd === 'git' && args.includes('--others')) {
        git('rm', '--cached', 'tracked');
        injected = true;
      }
      return result;
    };
    syncBuiltinESMExports();
    assert.throws(() => coverage(repo, vault), /Cannot inspect coverage/);
    assert.ok(injected);
  } finally {
    childProcess.spawnSync = spawn;
    syncBuiltinESMExports();
  }
});
