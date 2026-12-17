import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff scope '));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
  env.GIT_CEILING_DIRECTORIES = tmpdir();
  const opts = { cwd, env, encoding: 'utf8', stdio: 'pipe' };
  const git = (...args) => execFileSync('git', args, opts);
  const write = (name, content = 'file contents') => {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  const run = (exit, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args, '--json'], opts);
    assert.equal(status, exit, `${args}: ${stdout} ${stderr}`);
    if (exit === 2) return assert.ok((stdout + stderr).trim());
    return JSON.parse(stdout);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  write('outside.txt');
  write('src/login/form.js');
  git('add', '.');
  git('commit', '-qm', 'base');
  return { write, run, git };
}

test('scopes persist per checkpoint and match exact paths or descendants only', t => {
  const { run, write, git } = fixture(t);
  const scopes = ['src/login', 'test/login', 'user notes.txt', 'docs/api'];
  const saved = run(0, 'save', 'login', '--scope', 'src/login/', '--scope', scopes[1], '--scope', scopes[2], '--scope', scopes[3]);
  assert.deepEqual(saved.scopes, scopes);
  const plain = run(0, 'save');
  assert.ok(!('scopes' in plain));
  const list = run(0, 'list');
  assert.deepEqual(list.find(p => p.id === saved.id).scopes, scopes);
  assert.ok(!('scopes' in list.find(p => p.id === plain.id)));

  write('src/login/form.js', 'updated');
  write('test/login/new.js');
  write('user notes.txt');
  const inside = run(0, 'check', saved.shortId);
  assert.deepEqual(inside.scopes, scopes);
  assert.deepEqual(inside.outOfScopePaths, []);
  assert.equal(inside.files, 3);

  write('outside.txt', 'staged');
  git('add', 'outside.txt');
  write('outside.txt', 'working');
  write('src/login-old/form.js');
  // Do not create two directories differing only by case on Windows or macOS.
  write('docs/API/case.js');
  const report = run(1, 'check', saved.id);
  assert.deepEqual(report, { ...inside, ok: false, files: 6,
    outOfScopePaths: ['docs/API/case.js', 'outside.txt', 'src/login-old/form.js'] });
  assert.ok(!('outOfScopePaths' in run(0, 'check', plain.id)));
  const diff = run(0, 'diff', saved.id);
  assert.deepEqual(diff.staged.map(change => change.path), ['outside.txt']);
  assert.ok(diff.addedUntracked.includes('src/login-old/form.js'));
});

test('scope does not exempt protected paths or hide the old name of a rename', t => {
  const { run, write, git } = fixture(t);
  run(0, 'save', '--scope', 'src/login');
  write('src/login/.env');
  assert.deepEqual(run(1, 'check').protectedPaths, ['src/login/.env']);
  git('mv', 'outside.txt', 'src/login/moved.txt');
  assert.deepEqual(run(1, 'check').outOfScopePaths, ['outside.txt']);
});

test('rejects missing or nonliteral scopes and scope on other commands without saving', t => {
  const { run } = fixture(t);
  run(2, 'save', '--scope');
  for (const path of ['', '.', '..', 'src/./login', 'src/../login', '/src', 'C:/src', 'src\\login', 'src/*', 'a?']) {
    run(2, 'save', '--scope', 'valid', '--scope', path);
  }
  assert.deepEqual(run(0, 'list'), []);
  run(0, 'save');
  for (const command of ['list', 'check', 'diff', 'doctor']) run(2, command, '--scope', 'src');
});

test('brackets are literal in a quoted route, not a pattern', t => {
  const { run, write } = fixture(t);
  run(0, 'save', '--scope', 'app/users/[id]');
  write('app/users/[id]/page.ts');
  write('app/users/i/page.ts');
  assert.deepEqual(run(1, 'check').outOfScopePaths, ['app/users/i/page.ts']);
});
