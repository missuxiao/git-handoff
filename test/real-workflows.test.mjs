import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff workflow '));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
  env.GIT_CEILING_DIRECTORIES = tmpdir();
  const opts = { cwd, env, encoding: 'utf8', stdio: 'pipe' };
  const git = (...args) => execFileSync('git', args, opts);
  const write = (name, text) => {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const read = name => readFileSync(join(cwd, name), 'utf8');
  const run = (exit, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args, '--json'], {
      ...opts, cwd: join(cwd, 'packages/web')
    });
    assert.equal(status, exit, `${args}: ${stdout} ${stderr}`);
    return JSON.parse(stdout);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  write('src/login.js', 'base');
  write('packages/web/src/login.js', 'web base');
  git('add', '.');
  git('commit', '-qm', 'initial');
  return { git, write, read, run };
}

test('from packages/web, scope src refers to the root src, not packages/web/src', t => {
  const { write, run } = fixture(t);
  const saved = run(0, 'save', '--scope', 'src');
  write('src/login.js', 'root edit');
  write('packages/web/src/login.js', 'web edit');
  const report = run(1, 'check', saved.id);
  assert.equal(report.files, 2);
  assert.deepEqual(report.outOfScopePaths, ['packages/web/src/login.js']);
});

test('a draft lost to HEAD and then restored is flagged only while missing', t => {
  const { git, write, read, run } = fixture(t);
  const path = 'src/login.js';
  write(path, 'personal stash');
  git('stash', 'push', '-qm', 'personal');
  write('packages/web/src/login.js', 'staged web edit');
  git('add', '--', 'packages/web/src/login.js');
  write('notes.txt', 'private notes');
  write(path, 'unfinished login');
  const state = () => ({
    head: git('rev-parse', 'HEAD'),
    index: git('ls-files', '--stage', '-z'),
    stash: git('stash', 'list', '--format=%H'),
    notes: read('notes.txt'),
    web: read('packages/web/src/login.js')
  });
  const before = state();
  const saved = run(0, 'save', '--scope', 'packages/web');
  assert.deepEqual(saved.untracked, ['notes.txt']);
  assert.equal(read(path), 'unfinished login');
  assert.deepEqual(state(), before);

  write(path, git('show', `HEAD:${path}`));
  assert.equal(git('diff'), '');
  assert.equal(git('diff', 'HEAD', '--', path), '');
  const lost = run(0, 'diff', saved.id);
  assert.deepEqual(lost.overlapPaths, [path]);
  assert.deepEqual(lost.working.map(change => change.path), [path]);
  assert.deepEqual(lost.staged, []);
  assert.deepEqual(run(1, 'check', saved.id).outOfScopePaths, [path]);
  assert.equal(read(path), 'base');
  assert.deepEqual(state(), before);

  write(path, 'unfinished login');
  const restored = run(0, 'diff', saved.id);
  assert.deepEqual(restored.overlapPaths, []);
  assert.deepEqual(restored.working, []);
  assert.equal(run(0, 'check', saved.id).files, 0);
  assert.equal(read(path), 'unfinished login');
  assert.deepEqual(state(), before);
});
