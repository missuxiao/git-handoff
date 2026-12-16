import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Deliberately fixture-only. Never accept a caller-supplied repository.
function fixture(t, committed = true) {
  const cwd = mkdtempSync(join(tmpdir(), 'git-handoff-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(cwd, 'empty-config');
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trimEnd();
  const write = (name, text) => writeFileSync(join(cwd, name), text);
  const read = name => readFileSync(join(cwd, name), 'utf8');
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  write('a.txt', 'base');
  write('.gitignore', 'ignored.txt\n');
  if (committed) {
    git('add', '.');
    git('commit', '-qm', 'base');
  }
  return { git, write, read };
}

const ref = 'refs/git-handoff/demo';

test('clean checkout: stash create returns nothing; pin HEAD instead', t => {
  const { git, write } = fixture(t);
  assert.equal(git('stash', 'create'), '');
  git('update-ref', ref, 'HEAD', '');
  write('a.txt', 'agent');
  assert.equal(git('diff', '--name-only', ref), 'a.txt');
  assert.throws(() => git('update-ref', ref, 'HEAD', ''));
});

test('preserve existing stash, HEAD and separate staged/unstaged versions', t => {
  const { git, write, read } = fixture(t);
  write('a.txt', 'personal');
  git('stash', 'push', '-qm', 'personal');
  const stash = git('stash', 'list', '--format=%H');
  const head = git('rev-parse', 'HEAD');
  write('a.txt', 'staged');
  git('add', 'a.txt');
  write('a.txt', 'working');
  git('update-ref', ref, git('stash', 'create'), '');
  assert.equal(git('show', ':a.txt'), 'staged');
  assert.equal(read('a.txt'), 'working');
  assert.equal(git('diff', '--name-only', ref), '');
  write('a.txt', 'agent');
  git('add', 'a.txt');
  // Only this known, disposable fixture path is restored.
  git('restore', `--source=${ref}^2`, '--staged', '--', 'a.txt');
  git('restore', `--source=${ref}`, '--worktree', '--', 'a.txt');
  assert.equal(git('show', ':a.txt'), 'staged');
  assert.equal(read('a.txt'), 'working');
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('stash', 'list', '--format=%H'), stash);
});

test('untracked and ignored files are absent even when a stash object exists', t => {
  const { git, write } = fixture(t);
  write('new.txt', 'new');
  write('ignored.txt', 'ignored');
  assert.equal(git('stash', 'create'), '');
  write('a.txt', 'changed');
  const oid = git('stash', 'create');
  assert.ok(oid);
  assert.equal(git('ls-tree', '--name-only', oid, '--', 'new.txt', 'ignored.txt'), '');
  assert.equal(git('ls-files', '--others', '--exclude-standard'), 'new.txt');
});

test('unborn branch has no HEAD to use as fallback', t => {
  const { git } = fixture(t, false);
  assert.throws(() => git('rev-parse', '--verify', 'HEAD'));
  assert.throws(() => git('stash', 'create'));
});
