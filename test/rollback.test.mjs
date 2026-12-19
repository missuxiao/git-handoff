import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));

// Compare bytes, including the raw index, Git refs, stash, checkpoint metadata
// and ignored files. Avoid git status, which may itself refresh the index.
function snapshot(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  return Object.fromEntries(entries.map(entry => {
    const path = join(dir, entry.name);
    return [entry.name, entry.isDirectory() ? snapshot(path) : readFileSync(path)];
  }));
}

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff rollback '));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
  env.GIT_CEILING_DIRECTORIES = tmpdir();
  const opts = { cwd, env, encoding: 'utf8', stdio: 'pipe' };
  const git = (...args) => execFileSync('git', args, opts);
  const write = (path, text) => writeFileSync(join(cwd, path), text);
  const remove = path => unlinkSync(join(cwd, path));
  git('init', '-q', '-b', 'main');
  // A detached maintenance job can remove its lock during the byte-for-byte snapshot.
  git('config', 'maintenance.auto', 'false');
  git('config', 'gc.auto', '0');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  write('a.txt', 'base');
  write('b.txt', 'base');
  write('.gitignore', 'ignored.txt\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const save = () => JSON.parse(execFileSync(process.execPath, [cli, 'save', 'before', '--json'], opts));
  const rollback = (expected, ...args) => {
    const before = snapshot(cwd);
    const result = spawnSync(process.execPath, [cli, 'rollback', ...args, '--json'], opts);
    if (result.error) throw result.error;
    assert.deepEqual(snapshot(cwd), before, 'rollback changed the fixture');
    assert.equal(result.status, expected, `${result.stderr} ${result.stdout}`);
    if (expected === 2) return assert.ok((result.stdout + result.stderr).trim());
    const preview = JSON.parse(result.stdout);
    assert.equal(preview.dryRun, true);
    assert.ok(Array.isArray(preview.warnings));
    assert.ok(!preview.actions.some(a => a.layer === 'working' && a.action === 'remove'));
    return preview;
  };
  return { git, write, remove, save, rollback, cwd, opts };
}

function action(plan, path, layer) {
  const matches = plan.actions.filter(item => item.path === path && item.layer === layer);
  assert.equal(matches.length, 1, JSON.stringify(plan.actions));
  return matches[0].action;
}

test('rollback previews separate staged and working edits without writing files or Git state', t => {
  const { git, write, remove, save, rollback } = fixture(t);
  write('a.txt', 'personal');
  git('stash', 'push', '-qm', 'personal');
  write('a.txt', 'user staged');
  git('add', 'a.txt');
  write('a.txt', 'user working');
  write('draft.txt', 'draft');
  const point = save();
  write('a.txt', 'agent staged');
  git('add', 'a.txt');
  write('a.txt', 'agent working');
  remove('draft.txt');
  remove('b.txt');
  write('草稿 2.txt', 'private-untracked-content');
  write('ignored.txt', 'private-ignored-content');
  const plan = rollback(0, point.shortId, '--dry-run');
  assert.equal(plan.id, point.id);
  assert.equal(plan.shortId, point.shortId);
  assert.equal(plan.label, point.label);
  assert.equal(action(plan, 'a.txt', 'staged'), 'restore');
  assert.equal(action(plan, 'a.txt', 'working'), 'restore');
  assert.equal(action(plan, 'b.txt', 'working'), 'recreate');
  assert.deepEqual(plan.addedUntracked, ['草稿 2.txt']);
  assert.deepEqual(plan.removedUntracked, ['draft.txt']);
  assert.doesNotMatch(JSON.stringify(plan), /private-untracked-content|private-ignored-content|ignored\.txt/);
});

test('rollback will not delete worktree additions or overwrite an untracked replacement', t => {
  const { git, write, save, rollback } = fixture(t);
  save();
  git('rm', '-q', 'b.txt');
  write('b.txt', 'replacement not in Git');
  write('added.txt', 'agent addition');
  git('add', 'added.txt');
  const plan = rollback(0, '--dry-run');
  assert.equal(action(plan, 'added.txt', 'staged'), 'remove');
  assert.equal(action(plan, 'added.txt', 'working'), 'blocked');
  assert.equal(action(plan, 'b.txt', 'working'), 'blocked');
});

test('rollback requires an explicit dry-run and a valid matching baseline', t => {
  const { git, write, save, rollback } = fixture(t);
  const point = save();
  write('a.txt', 'keep');
  rollback(2);
  rollback(2, point.id);
  rollback(2, '--yes');
  rollback(2, '--dry-run', '../HEAD');
  git('switch', '-qc', 'other');
  rollback(2, point.id, '--dry-run');
});

test('rollback does not suggest overwriting an ignored replacement absent from the untracked list', t => {
  const { git, write, save, rollback } = fixture(t);
  write('ignored.txt', 'formerly tracked');
  git('add', '-f', 'ignored.txt');
  const point = save();
  assert.deepEqual(rollback(0, point.id, '--dry-run').actions, []);
  git('rm', '-qf', 'ignored.txt');
  write('ignored.txt', 'private-ignored-replacement');
  const plan = rollback(0, '--dry-run');
  assert.deepEqual(plan.addedUntracked, []);
  assert.equal(action(plan, 'ignored.txt', 'working'), 'blocked');
  assert.doesNotMatch(JSON.stringify(plan), /private-ignored-replacement/);
});

test('rollback blocks discarding a staged addition when the working copy is gone or different', t => {
  const { git, write, remove, save, rollback, cwd, opts } = fixture(t);
  save();
  write('only-in-index.txt', 'only staged version');
  write('also-edited.txt', 'staged version');
  git('add', 'only-in-index.txt', 'also-edited.txt');
  remove('only-in-index.txt');
  write('also-edited.txt', 'different version');
  const plan = rollback(0, '--dry-run');
  assert.equal(action(plan, 'only-in-index.txt', 'staged'), 'blocked');
  assert.equal(action(plan, 'also-edited.txt', 'staged'), 'blocked');
  const before = snapshot(cwd);
  const text = execFileSync(process.execPath, [cli, 'rollback', '--dry-run'], {
    ...opts, env: { ...opts.env, LC_ALL: 'zh_CN.UTF-8' },
  });
  assert.match(text, /仅预览，未写入/);
  assert.match(text, /暂存区 · 需复核.*only-in-index/);
  assert.match(text, /暂存版本可能是唯一副本/);
  assert.deepEqual(snapshot(cwd), before);
});

test('dry-run on save is rejected, not silently ignored', t => {
  const { cwd, opts, git, write } = fixture(t);
  assert.equal(git('config', '--local', '--get', 'maintenance.auto').trim(), 'false');
  assert.equal(git('config', '--local', '--get', 'gc.auto').trim(), '0');
  write('.git/objects/maintenance.lock', 'keep this test lock');
  const before = snapshot(cwd);
  const result = spawnSync(process.execPath, [cli, 'save', '--dry-run'], opts);
  assert.equal(result.status, 2);
  assert.deepEqual(snapshot(cwd), before);
});
