import assert from 'node:assert/strict';
import cp, { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { historicalCheckpoint, resolveCheckpoint, save } from '../dist/src/core/checkpoint.js';
import { gitHistory, gitSource } from '../dist/src/core/git-source.js';
import { repository } from '../dist/src/core/git.js';
import { diff } from '../dist/src/core/diff.js';
import { MAX_FILE } from '../dist/src/core/snapshot.js';

function fixture(t, hash = 'sha1') {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff historical '));
  const inherited = Object.entries(process.env).filter(([key]) => /^GIT_/i.test(key));
  for (const [key] of inherited) delete process.env[key];
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
  process.env.GIT_CEILING_DIRECTORIES = tmpdir();
  t.after(() => {
    for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
    Object.assign(process.env, Object.fromEntries(inherited));
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  });
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trimEnd();
  const write = (file, data) => writeFileSync(join(cwd, file), data);
  const read = file => readFileSync(join(cwd, file));
  git('init', '-q', '-b', 'main', '--object-format=' + hash);
  git('config', 'maintenance.auto', 'false');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  write('base.txt', 'original');
  write('.gitignore', 'ignored.txt\n');
  git('add', '.');
  git('commit', '-qm', 'initial');
  return { cwd, git, write, read };
}

test('historical exports keep both saved layers after a commit, branch change and deletion', async t => {
  const { cwd, git, write, read } = fixture(t);
  write('base.txt', 'personal');
  git('stash', 'push', '-qm', 'personal');
  mkdirSync(join(cwd, 'folder'));
  const path = 'folder/草稿 [1].bin';
  const staged = Buffer.from([0, 255, 10, 13, 0]);
  const working = Buffer.from([10, 0, 254]);
  write(path, staged);
  git('add', '--', path);
  write(path, working);
  write('private.txt', 'untracked');
  write('ignored.txt', 'ignored');
  const point = await save(cwd, 'before');
  git('commit', '-qm', 'advance');
  git('switch', '-qc', 'elsewhere');
  git('rm', '-qf', '--', path);
  git('commit', '-qm', 'remove');
  write('base.txt', 'new staged');
  git('add', '--', 'base.txt');
  write('base.txt', 'new draft');
  const state = () => [git('rev-parse', 'HEAD'), git('symbolic-ref', 'HEAD'), git('stash', 'list', '--format=%H'),
    read('.git/index'), read('base.txt'), read('private.txt'), read('ignored.txt')];
  const before = state();
  await assert.rejects(resolveCheckpoint(cwd, point.id), /No matching/);
  assert.equal(historicalCheckpoint(cwd, point.shortId.toUpperCase()).id, point.id);
  assert.equal(historicalCheckpoint(cwd, point.id).head, point.head);
  for (const id of ['', undefined, 'HEAD', '../main', '012', point.id + '0']) {
    assert.throws(() => historicalCheckpoint(cwd, id));
  }
  const source = gitSource(cwd, point.shortId);
  const { snapshot } = source;
  assert.equal(snapshot.id, point.id);
  assert.equal(snapshot.head, point.head);
  assert.equal(snapshot.createdAt, point.createdAt);
  const files = ['.gitignore', 'base.txt', path];
  assert.deepEqual(snapshot.working.map(e => e.path), files);
  assert.deepEqual(snapshot.staged.map(e => e.path), files);
  const selected = [snapshot.staged[2], snapshot.working[2], snapshot.staged[2]];
  assert.deepEqual([...source.read(selected)], [staged, working, staged]);
  assert.deepEqual([...source.read([])], []);
  assert.deepEqual(gitSource(cwd, point.id, { layer: 'staged' }).snapshot.working, []);
  assert.deepEqual(state(), before);
});

test('historical IDs must be unique and have matching checkpoint metadata and references', async t => {
  const { cwd, git, write, read } = fixture(t);
  const point = await save(cwd);
  const file = id => '.git/git-handoff/' + id + '.json';
  const other = point.id.slice(0, -1) + (point.id.endsWith('a') ? 'b' : 'a');
  write(file(other), JSON.stringify({ ...JSON.parse(read(file(point.id))), id: other }));
  git('update-ref', 'refs/git-handoff/' + other, point.oid, '');
  assert.throws(() => historicalCheckpoint(cwd, point.shortId), /Ambiguous/);
  assert.equal(historicalCheckpoint(cwd, other).id, other);
  write('base.txt', 'change');
  git('commit', '-qam', 'new commit');
  git('update-ref', 'refs/git-handoff/' + other, 'HEAD', point.oid);
  assert.throws(() => gitSource(cwd, other), /Incomplete or invalid/);
});

test('a literal file can be read without following or exporting unrelated symlinks', async t => {
  const { cwd, git, write } = fixture(t);
  git('config', 'core.symlinks', 'false');
  write('link', 'original');
  git('update-index', '--add', '--cacheinfo', '120000', git('rev-parse', 'HEAD:base.txt'), 'link');
  mkdirSync(join(cwd, 'dir'));
  write('dir/-[x].txt', '');
  git('add', '--', 'dir');
  git('commit', '-qm', 'link and regular file');
  const { id } = await save(cwd);
  assert.throws(() => gitSource(cwd, id));
  for (const file of ['link', 'dir', 'dir/*', ':(glob)*', '../base.txt', 'not-there', '']) {
    assert.throws(() => gitSource(cwd, id, { layer: 'working', file }));
  }
  const source = gitSource(join(cwd, 'dir'), id, { layer: 'working', file: 'dir/-[x].txt' });
  assert.deepEqual(source.snapshot.staged, []);
  assert.deepEqual(source.snapshot.working.map(e => e.path), ['dir/-[x].txt']);
  assert.deepEqual([...source.read(source.snapshot.working)], [Buffer.alloc(0)]);
});

test('batch reads are bounded, ordered and reject damaged frames or unexpected object IDs', async t => {
  const { cwd } = fixture(t, 'sha256');
  const point = await save(cwd);
  const source = gitSource(cwd, point.id);
  const entries = source.snapshot.working;
  assert.equal(entries[0].blobOid.length, 64);
  let fault = '';
  let batches = 0;
  const exec = cp.execFileSync;
  cp.execFileSync = (cmd, args, opts) => {
    const output = exec(cmd, args, opts);
    if (!args.includes('--batch')) return output;
    batches++;
    if (fault === 'truncate') return output.subarray(0, -1);
    if (fault === 'append') return Buffer.concat([output, Buffer.from('\n')]);
    if (fault === 'bytes') output[output.indexOf(10) + 1] ^= 1;
    if (fault === 'type') output[output.indexOf('blob')] ^= 1;
    return output;
  };
  syncBuiltinESMExports();
  try {
    const many = Array.from({ length: 603 }, (_, i) => entries[i % 2]);
    const output = [...source.read(many)];
    assert.ok(batches > 1 && batches < 10);
    assert.deepEqual(output.map(b => b.toString()), many.map(e => e.path === 'base.txt' ? 'original' : 'ignored.txt\n'));
    for (fault of ['truncate', 'append', 'bytes', 'type']) {
      assert.throws(() => [...source.read(entries)]);
    }
    fault = '';
    for (const blobOid of ['HEAD', entries[0].blobOid + '\nHEAD', point.head]) {
      assert.throws(() => [...source.read([{ ...entries[0], blobOid }])]);
    }
  } finally {
    cp.execFileSync = exec;
    syncBuiltinESMExports();
  }
});

test('an oversized blob prevents a full export but not a selected regular file', async t => {
  const { cwd, git, write } = fixture(t);
  write('big', '');
  truncateSync(join(cwd, 'big'), MAX_FILE + 1);
  git('add', '--', 'big');
  git('commit', '-qm', 'large file');
  const { id } = await save(cwd);
  assert.throws(() => gitSource(cwd, id), /32 MiB/);
  assert.throws(() => gitSource(cwd, id, { layer: 'working', file: 'big' }), /32 MiB/);
  const source = gitSource(cwd, id, { layer: 'working', file: 'base.txt' });
  assert.deepEqual([...source.read(source.snapshot.working)], [Buffer.from('original')]);
});

test('history still finds a file when its name later became a directory or symbolic link', async t => {
  const {cwd, git, write} = fixture(t);
  const first = await save(cwd);
  git('rm', '-q', 'base.txt');
  mkdirSync(join(cwd, 'base.txt'));
  write('base.txt/nested', 'child');
  git('add', '--', 'base.txt/nested');
  git('commit', '-qm', 'directory');
  await save(cwd);
  git('rm', '-rq', 'base.txt');
  git('config', 'core.symlinks', 'false');
  write('base.txt', 'target');
  const link = git('hash-object', '-w', 'base.txt');
  git('update-index', '--add', '--cacheinfo', '120000', link, 'base.txt');
  git('commit', '-qm', 'symlink');
  const last = await save(cwd);
  assert.deepEqual(gitHistory(cwd, 'base.txt').map(item => item.id), [first.id]);
  assert.throws(() => gitSource(cwd, last.id, { layer: 'working', file: 'base.txt' }));
});

test('repository batches verified identity at the root, never trusts incomplete or ambiguous replies', t => {
  const { git } = fixture(t, 'sha256');
  const root = resolve(git('rev-parse', '--show-toplevel'));
  git('tag', 'main');
  const expected = { root, gitDir: resolve(git('rev-parse', '--absolute-git-dir')),
    head: git('rev-parse', '--verify', 'HEAD^{commit}'), branch: 'refs/heads/main' };
  const spawn = cp.spawnSync, exec = cp.execFileSync;
  const calls = [];
  let fault;
  function record(args, opts) {
    calls.push({ args, hidden: opts.windowsHide, shell: opts.shell });
  }
  try {
    cp.execFileSync = (cmd, args, opts) => {
      record(args, opts);
      return exec(cmd, args, opts);
    };
    cp.spawnSync = (cmd, args, opts) => {
      record(args, opts);
      if (fault && args.includes('--show-toplevel') && args.includes('--symbolic-full-name')) return fault;
      return spawn(cmd, args, opts);
    };
    syncBuiltinESMExports();
    assert.deepEqual(repository(root), expected);
    const queries = () => calls.filter(c => c.args.includes('rev-parse'));
    if (/[\r\n]/.test(root) || (process.platform === 'win32' && root.startsWith('\\\\'))) {
      assert.ok(queries().length >= 3, 'ambiguous paths use separate queries');
      return;
    }
    assert.equal(queries().length, 1);
    assert.ok(queries()[0].args.includes('HEAD^{commit}'));
    assert.ok(queries()[0].args.includes('--symbolic-full-name'));
    assert.ok(!calls.some(c => c.args.includes('symbolic-ref')));
    assert.ok(calls.some(c => c.args.includes('show-ref') && c.args.includes('--verify') && c.args.includes(expected.branch)));
    assert.ok(calls.every(c => c.hidden && !c.shell));
    const reply = (text, stderr = '', status = 0) => ({ status, stdout: Buffer.from(text), stderr: Buffer.from(stderr) });
    const falseHead = 'a'.repeat(64);
    const valid = [root, expected.gitDir, falseHead, expected.branch, ''].join('\n');
    for (fault of [
      reply(valid.replace(expected.branch, 'HEAD')), reply(valid.replace(expected.branch, 'refs/heads/HEAD')),
      reply(valid.replace(expected.branch, 'refs/tags/HEAD')), reply(valid.replace(expected.branch, 'refs/heads/')),
      ...(process.platform === 'win32' ? [reply(valid.replace(expected.gitDir, '/drive-missing'))] : []),
      reply(valid, 'private warning'), reply(valid, '', 128), reply(valid.slice(0, -1)),
      reply(valid.replace(falseHead, '0'.repeat(64))), reply(valid + 'extra\n'), reply(valid.replace(falseHead, 'a'.repeat(39))),
      reply(valid.replace(expected.gitDir, 'relative')),
      reply(valid.replace(expected.gitDir, expected.gitDir + '\nmore')),
    ]) {
      calls.length = 0;
      assert.deepEqual(repository(root), expected);
      assert.equal(queries().length, 4);
      assert.ok(calls.every(c => c.hidden && !c.shell));
    }
    calls.length = 0;
    process.env.GIT_INDEX_FILE = join(root, 'other-index');
    assert.throws(() => repository(root), /Custom Git/);
    assert.equal(calls.length, 0);
  } finally {
    delete process.env.GIT_INDEX_FILE;
    Object.assign(cp, { spawnSync: spawn, execFileSync: exec });
    syncBuiltinESMExports();
  }
});

test('save and diff re-read the branch even when the commit stays the same', async t => {
  const { cwd, git, write, read } = fixture(t);
  const point = await save(cwd);
  git('branch', 'changed');
  write('base.txt', 'draft');
  write('private.txt', 'private');
  const index = git('ls-files', '--stage', '-z');
  const refs = git('for-each-ref', 'refs/git-handoff/');
  const spawn = cp.spawnSync;
  let reads = 0;
  try {
    cp.spawnSync = (cmd, args, opts) => {
      if (args.includes('--show-toplevel') && ++reads === 2) git('symbolic-ref', 'HEAD', 'refs/heads/changed');
      return spawn(cmd, args, opts);
    };
    syncBuiltinESMExports();
    await assert.rejects(save(cwd), /changed during save/);
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    reads = 0;
    await assert.rejects(diff(cwd, point.id), /changed during diff/);
  } finally {
    cp.spawnSync = spawn;
    syncBuiltinESMExports();
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
  }
  assert.equal(git('for-each-ref', 'refs/git-handoff/'), refs);
  assert.equal(git('rev-parse', 'HEAD'), point.head);
  assert.equal(git('ls-files', '--stage', '-z'), index);
  assert.equal(read('base.txt').toString(), 'draft');
  assert.equal(read('private.txt').toString(), 'private');
});

test('a redirected checkout cannot save into another repository even with identical commits and branches', async t => {
  const { cwd, git, read, write } = fixture(t);
  const other = join(cwd, '独立 checkout');
  git('clone', '-q', '--no-local', cwd, other);
  const expected = repository(other);
  assert.equal(expected.head, git('rev-parse', 'HEAD'));
  assert.equal(expected.branch, git('symbolic-ref', 'HEAD'));
  mkdirSync(join(other, 'nested'));
  assert.deepEqual(repository(join(other, 'nested')), expected);
  mkdirSync(join(cwd, 'nested'));
  write('private.txt', 'private');
  git('config', 'core.worktree', other);
  const state = () => [cwd, other].map(dir => ['HEAD', 'index'].map(name => readFileSync(join(dir, '.git', name))));
  const before = state();
  for (const from of [cwd, join(cwd, 'nested')]) {
    await assert.rejects(save(from), /different Git directories/);
  }
  assert.deepEqual(state(), before);
  assert.equal(read('private.txt').toString(), 'private');
  for (const dir of [cwd, other]) {
    assert.equal(existsSync(join(dir, '.git/git-handoff')), false);
    assert.equal(git('-C', dir, 'for-each-ref', 'refs/git-handoff/'), '');
  }
});

test('a tag named HEAD cannot stand in for an unborn branch, even without ambiguity warnings', async t => {
  const { cwd, git } = fixture(t);
  const original = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/tags/HEAD', original);
  git('config', 'core.warnAmbiguousRefs', 'false');
  git('commit', '--allow-empty', '-qm', 'different commit');
  assert.equal(repository(cwd).head, git('show-ref', '--verify', '--hash', 'refs/heads/main'));
  git('symbolic-ref', 'HEAD', 'refs/heads/unborn');
  const refs = git('for-each-ref');
  await assert.rejects(save(cwd), /branch and HEAD|Cannot resolve HEAD/);
  assert.equal(git('for-each-ref'), refs);
  assert.equal(existsSync(join(cwd, '.git/git-handoff')), false);
});
