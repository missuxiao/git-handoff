import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));

function fixture(t, initialize = true) {
  const cwd = mkdtempSync(join(tmpdir(), 'checkpoint cli '));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
  env.GIT_CEILING_DIRECTORIES = tmpdir();
  const opts = { cwd, env, encoding: 'utf8', stdio: 'pipe' };
  const git = (...args) => execFileSync('git', args, opts).trimEnd();
  const write = (file, data) => writeFileSync(join(cwd, file), data);
  const read = file => readFileSync(join(cwd, file), 'utf8');
  const run = (exit, ...args) => {
    const result = spawnSync(process.execPath, [cli, ...args, '--json'], opts);
    if (result.error) throw result.error;
    assert.equal(result.status, exit, `${args}: ${result.stderr} ${result.stdout}`);
    if (exit === 0) return JSON.parse(result.stdout);
    assert.ok((result.stderr + result.stdout).trim(), 'expected a diagnostic');
  };
  if (initialize) {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'core.autocrlf', 'false');
    write('a.txt', 'A');
    write('.gitignore', 'ignored.txt\n');
    git('add', '.');
    git('commit', '-qm', 'initial');
  }
  return { git, write, read, env, cwd, ok: (...args) => run(0, ...args), fail: (...args) => run(2, ...args) };
}

function assertDelta(result, { staged = [], working = [], added = [], removed = [] } = {}) {
  const paths = changes => changes.map(change => change.path).sort();
  assert.deepEqual(paths(result.staged), staged);
  assert.deepEqual(paths(result.working), working);
  assert.deepEqual(result.addedUntracked, added);
  assert.deepEqual(result.removedUntracked, removed);
}

test('CLI compares staged and working versions separately, preserving the original handoff', t => {
  const { git, write, read, ok } = fixture(t);
  write('a.txt', 'personal');
  git('stash', 'push', '-qm', 'personal');
  const stash = git('stash', 'list', '--format=%H');
  const head = git('rev-parse', 'HEAD');
  write('a.txt', 'B');
  git('add', 'a.txt');
  write('a.txt', 'C');
  write('draft.txt', 'private draft');
  write('ignored.txt', 'ignored');
  const saved = ok('save', '改按钮前');
  assert.ok(saved.id);
  assert.deepEqual(saved.untracked, ['draft.txt']);
  assert.equal(git('show', ':a.txt'), 'B');
  assert.equal(read('a.txt'), 'C');
  assertDelta(ok('diff'));

  write('a.txt', 'D');
  write('new.txt', 'new');
  assertDelta(ok('diff', saved.id), { working: ['a.txt'], added: ['new.txt'] });
  git('add', 'a.txt');
  assertDelta(ok('diff'), { staged: ['a.txt'], working: ['a.txt'], added: ['new.txt'] });
  write('a.txt', 'C');
  assertDelta(ok('diff'), { staged: ['a.txt'], added: ['new.txt'] });
  assert.equal(git('show', ':a.txt'), 'D');
  assert.equal(read('a.txt'), 'C');
  assert.equal(read('draft.txt'), 'private draft');
  assert.equal(read('ignored.txt'), 'ignored');
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('stash', 'list', '--format=%H'), stash);
});

test('CLI lists repeated labels newest first and compares against an explicit clean checkpoint', t => {
  const { git, ok, write } = fixture(t);
  const label = '修改 / ui';
  assert.deepEqual(ok('list'), []);
  const first = ok('save', label);
  const file = '-数据 1.bin';
  write(file, Buffer.from([0, 1, 2]));
  git('add', '--', file);
  const second = ok('save', label);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(ok('list').map(c => [c.id, c.label]), [[second.id, label], [first.id, label]]);
  assert.equal(ok('diff').id, second.id);
  assertDelta(ok('diff', first.id), { staged: [file], working: [file] });
});

test('CLI tracks only name changes for untracked files, without backing up their contents', t => {
  const { git, write, ok } = fixture(t);
  write('draft.txt', 'not tracked');
  const saved = ok('save');
  assert.deepEqual(saved.untracked, ['draft.txt']);
  assert.equal(git('ls-tree', '--name-only', saved.oid, '--', 'draft.txt'), '');
  write('draft.txt', 'still not tracked');
  assertDelta(ok('diff'));
  git('add', 'draft.txt');
  assertDelta(ok('diff'), { staged: ['draft.txt'], working: ['draft.txt'], removed: ['draft.txt'] });
});

test('CLI rejects missing or invalid checkpoint IDs and branch or HEAD mismatches', t => {
  const { git, ok, fail } = fixture(t);
  fail('diff');
  const { id } = ok('save');
  fail('diff', '../HEAD');
  git('switch', '-qc', 'other');
  fail('diff', id);
  git('switch', '-q', 'main');
  git('commit', '-qm', 'next', '--allow-empty');
  fail('diff', id);
  fail('diff');
});

test('CLI reports errors outside a repository and before the initial commit', t => {
  const { git, fail } = fixture(t, false);
  fail('save');
  git('init', '-q', '-b', 'main');
  fail('save');
});

test('CLI refuses a missing checkpoint reference instead of silently falling back', t => {
  const { git, ok, fail } = fixture(t);
  ok('save', 'older');
  const { id } = ok('save', 'latest');
  const ref = git('for-each-ref', '--format=%(refname)').split(/\r?\n/).find(name => name.endsWith(`/${id}`));
  assert.ok(ref, 'expected a dedicated checkpoint reference');
  git('update-ref', '-d', ref);
  fail('list');
  fail('diff');
  const before = git('for-each-ref', 'refs/git-handoff/');
  fail('save', 'must not create an unusable checkpoint');
  assert.equal(git('for-each-ref', 'refs/git-handoff/'), before);
});

test('CLI exposes both sides of a rename and keeps a CRLF file intact', t => {
  const { git, write, read, ok } = fixture(t);
  write('a.txt', 'first\r\nsecond\r\n');
  git('add', 'a.txt');
  ok('save');
  const destination = '新 名.txt';
  git('mv', 'a.txt', destination);
  const delta = ok('diff');
  for (const changes of [delta.staged, delta.working]) {
    assert.deepEqual(Object.fromEntries(changes.map(c => [c.path, c.status])), { 'a.txt': 'D', [destination]: 'A' });
  }
  assert.equal(read(destination), 'first\r\nsecond\r\n');
});

test('CLI rejects unsupported index flags, submodules and detached HEAD', t => {
  const { git, fail } = fixture(t);
  git('update-index', '--assume-unchanged', 'a.txt');
  fail('save');
  git('update-index', '--no-assume-unchanged', 'a.txt');
  git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD')},module`);
  fail('save');
  git('update-index', '--force-remove', 'module');
  git('switch', '-q', '--detach', 'HEAD');
  fail('save');
});

test('two linked worktrees keep separate checkpoints and never use each other’s IDs', t => {
  const { git, ok, fail, write, read, env } = fixture(t);
  const other = mkdtempSync(join(tmpdir(), 'handoff-other-'));
  t.after(() => rmSync(other, { recursive: true, force: true, maxRetries: 3 }));
  git('worktree', 'add', '-qb', 'feature', other);
  const first = ok('save', 'main');
  write('a.txt', 'main edits');
  const second = execFileSync(process.execPath, [cli, 'save', 'feature', '--json'], {
    cwd: other, env, encoding: 'utf8',
  });
  const feature = JSON.parse(second);
  assert.notEqual(feature.id, first.id);
  assert.deepEqual(ok('list').map(item => item.id), [first.id]);
  fail('diff', feature.id);
  assertDelta(ok('diff'), { working: ['a.txt'] });
  assert.equal(read('a.txt'), 'main edits');
  assert.equal(readFileSync(join(other, 'a.txt'), 'utf8'), 'A');
});

test('an occupied save lock refuses a second save and preserves the first writer', t => {
  const { ok, fail, write, read } = fixture(t);
  const first = ok('save');
  write('.git/git-handoff/save.lock', 'other');
  fail('save');
  assert.equal(read('.git/git-handoff/save.lock'), 'other');
  assert.deepEqual(ok('list').map(x => x.id), [first.id]);
});

test('CLI exposes a usable short ID and retains the full ID for automation', t => {
  const { ok } = fixture(t);
  const saved = ok('save', 'label');
  const [point] = ok('list');
  assert.match(point.shortId, /^[a-f0-9]{4}$/);
  assert.equal(saved.shortId, point.shortId);
  assert.equal(ok('diff', point.shortId).id, saved.id);
});

test('human output teaches the exact comparison command and marks the applicable default', t => {
  const { cwd, env, git } = fixture(t);
  const text = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' });
  assert.match(text('list'), /handoff save/);
  const saved = text('save', '改按钮前');
  const id = saved.match(/handoff diff ([0-9a-f]{4,16})\b/)?.[1];
  assert.ok(id, saved);
  assert.match(text('list'), new RegExp(`\\* ${id} .*改按钮前`));
  assert.match(text('diff'), new RegExp(`${id} .*改按钮前`));
  assert.match(text('check', id), new RegExp(`${id} .*改按钮前`));
  git('switch', '-qc', 'other');
  assert.doesNotMatch(text('list'), new RegExp(`\\* ${id} `));
});

test('diff highlights only paths changed both before and after handoff, once per path', t => {
  const { git, write, ok, cwd, env } = fixture(t);
  const path = '-草稿 1.txt';
  write(path, 'first draft');
  write('untouched.txt', 'draft');
  git('add', '--', path, 'untouched.txt');
  write('a.txt', 'B');
  git('add', 'a.txt');
  write('a.txt', 'A'); // Working file matches HEAD, but the index has a draft.
  write('notes.txt', 'untracked');
  const point = ok('save');
  assert.deepEqual(ok('diff').overlapPaths, []);
  write(path, 'edit');
  git('add', '--', path);
  write(path, 'more edits');
  write('a.txt', 'C');
  write('notes.txt', 'not captured');
  write('new.txt', 'new');
  const before = git('status', '--porcelain=v1', '-z');
  const report = ok('diff', point.shortId);
  assert.deepEqual(report.overlapPaths, [path, 'a.txt']);
  const text = execFileSync(process.execPath, [cli, 'diff', point.shortId], { cwd, env: { ...env, LC_ALL: 'zh_CN.UTF-8' }, encoding: 'utf8' });
  assert.match(text.split('暂存区:')[0], /交接前已有改动[\s\S]*-草稿 1.txt[\s\S]*a.txt/);
  assert.equal(git('status', '--porcelain=v1', '-z'), before);
  assert.equal(git('show', ':a.txt'), 'B');
});

test('overlap uses the selected checkpoint and includes working-only drafts, not clean baselines', t => {
  const { write, ok } = fixture(t);
  const clean = ok('save');
  write('a.txt', 'draft');
  const dirty = ok('save');
  assert.deepEqual(ok('diff', clean.id).overlapPaths, []);
  write('a.txt', 'A');
  assert.deepEqual(ok('diff', dirty.id).overlapPaths, ['a.txt']);
  assert.deepEqual(ok('diff', clean.id).overlapPaths, []);
});

test('a corrupt task scope cannot silently disable review or create a new checkpoint', t => {
  const { git, ok, fail, cwd } = fixture(t);
  const original = ok('save', 'legacy');
  const file = join(cwd, '.git', 'git-handoff', `${original.id}.json`);
  const record = JSON.parse(readFileSync(file, 'utf8'));
  const refs = () => git('for-each-ref', 'refs/git-handoff');
  const before = refs();
  for (const bad of [{ version: 1, scopes: ['src'] }, { version: 2 }, { version: 2, scopes: [] },
    { version: 2, scopes: ['src/../other'] }, { version: 2, scopes: [false] }]) {
    writeFileSync(file, JSON.stringify({ ...record, ...bad }));
    fail('check');
  }
  fail('save');
  assert.equal(refs(), before);
});

test('human output follows locale without translating data or JSON', t => {
  const { cwd, env, write } = fixture(t);
  const run = (locale, exit, ...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd, env: { ...env, LC_ALL: locale, LANG: 'zh_CN.UTF-8' }, encoding: 'utf8',
    });
    assert.equal(result.status, exit, result.stderr);
    return result.stdout + result.stderr;
  };
  const zh = (...args) => run('zh_CN.UTF-8', 0, ...args);
  const en = (...args) => run('en_US.UTF-8', 0, ...args);
  assert.match(zh('--help'), /保存检查点/);
  assert.doesNotMatch(zh('--help'), /Quick start|Untracked|Save a checkpoint/);
  assert.doesNotMatch(en('--help'), /\p{Script=Han}/u);
  assert.match(run('zh', 2, 'save', '--scope'), /--scope.*路径/);
  assert.match(run('zh', 2, '--hepl'), /未知选项/);
  assert.match(run('zh', 2, 'diff'), /没有匹配/);
  assert.match(run('zh', 2, 'save', '--scope', '../bad'), /相对路径/);
  assert.match(run('zh', 2, 'rollback'), /仅支持预览/);
  assert.doesNotMatch(run('en', 2, 'rollback'), /\p{Script=Han}/u);
  assert.equal(run('zh', 2, 'rollback', '--json'), run('en', 2, 'rollback', '--json'));
  write('a.txt', 'draft');
  write('extra', 'untracked');
  const saved = zh('save', 'ui / api', '--scope', 'a.txt');
  assert.match(saved, /已保存.*"ui \/ api"/);
  assert.doesNotMatch(saved, /Saved|Scope|Compare|Names only/);
  assert.doesNotMatch(en('save', 'ui / api'), /\p{Script=Han}/u);
  write('a.txt', 'edited');
  write('notes.txt', 'notes');
  for (const args of [['list'], ['diff'], ['doctor'], ['rollback', '--dry-run']]) {
    assert.doesNotMatch(en(...args), /\p{Script=Han}/u);
    assert.doesNotMatch(zh(...args), /Label|Default|Compare|Staged|Working|Untracked|Supported|Readable|Preview|restore|save lock/i);
    assert.equal(zh(...args, '--json'), en(...args, '--json'));
  }
  assert.match(zh('doctor'), /可读取的检查点.*2/);
  assert.match(en('diff'), /Changed before and after handoff: 1/);
  assert.match(zh('diff'), /交接前已有改动/);
});

test('option terminator makes --json positional', t => {
  const { cwd, env } = fixture(t);
  const p = spawnSync(process.execPath, [cli, 'unknown', '--', '--json'], { cwd, env: {...env, LC_ALL:'en_US.UTF-8'}, encoding:'utf8' });
  assert.equal(p.status, 2);
  assert.match(p.stderr, /^Error:/);
});
