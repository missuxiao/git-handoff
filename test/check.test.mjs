import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff check '));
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
  write('.gitignore', 'ignored/\n');
  write('a.txt');
  write('package-lock.json');
  git('add', '.');
  git('commit', '-qm', 'base');
  const human = (status, lang) => {
    const result = spawnSync(process.execPath, [cli, 'check'], { ...opts, env: { ...env, LC_ALL: lang } });
    assert.equal(result.status, status, result.stderr);
    return result.stdout;
  };
  return { write, run, git, human };
}

test('check returns 2 without a matching checkpoint and counts distinct paths at the 20-file boundary', t => {
  const { run, write, git } = fixture(t);
  run(2, 'check');
  const saved = run(0, 'save', 'demo');
  run(2, 'check', '../HEAD');
  write('a.txt', 'staged');
  git('add', 'a.txt');
  write('a.txt', 'working');
  for (let i = 1; i < 20; i++) write(`file ${i}`);
  const report = run(0, 'check', saved.shortId);
  assert.deepEqual(report, {
    id: saved.id, shortId: saved.shortId, label: 'demo', ok: true,
    files: 20, protectedPaths: [], overLimit: false, maxFiles: 20,
  });
  write('file 20');
  assert.deepEqual(run(1, 'check'), { ...report, files: 21, overLimit: true, ok: false });
});

test('check reports protected path changes across layers, including rename and untracked removal, without edits', t => {
  const { run, write, git } = fixture(t);
  write('sub/.env.local');
  const saved = run(0, 'save');
  assert.equal(run(0, 'check').files, 0);
  git('add', 'sub/.env.local');
  git('mv', 'sub/.env.local', 'notes.txt');
  git('mv', 'package-lock.json', 'old.txt');
  const paths = ['.env', '.github/workflows/ci.yml', 'sub/npm-shrinkwrap.json', 'sub/yarn.lock', 'sub/pnpm-lock.yaml'];
  for (const name of [...paths, 'sub/.env.example', 'sub/.github/workflows/ci.yml', 'ignored/.env']) write(name);
  const before = git('status', '--porcelain=v1', '-z');
  const report = run(1, 'check', saved.id);
  assert.equal(report.files, 11);
  assert.equal(report.ok, false);
  assert.equal(report.overLimit, false);
  assert.deepEqual(report.protectedPaths, [...paths, 'sub/.env.local', 'package-lock.json'].sort());
  assert.equal(git('status', '--porcelain=v1', '-z'), before);
});

test('check groups every reason for a path in one localized line, without changing JSON', t => {
  const { write, run, human } = fixture(t);
  write('package-lock.json', 'draft');
  write('notes.txt', 'untracked draft');
  const saved = run(0, 'save', 'task', '--scope', 'src');
  write('package-lock.json', 'edited');
  const zh = human(1, 'zh_CN');
  assert.equal(zh.match(/package-lock\.json/g)?.length, 1);
  assert.match(zh, /package-lock\.json.*超出范围.*受保护.*交接前已有改动/);
  assert.match(zh, /未跟踪.*内容/);
  assert.ok(zh.includes(`handoff diff ${saved.shortId}`));
  assert.doesNotMatch(zh, /Protected|Review/);
  const en = human(1, 'en_US');
  assert.match(en, /package-lock\.json.*Out of scope.*Protected.*Unfinished at handoff/);
  assert.doesNotMatch(en, /[\u4e00-\u9fff]/);
  const json = run(1, 'check');
  assert.equal(json.files, 1);
  assert.deepEqual(json.outOfScopePaths, json.protectedPaths);
  assert.ok(!('overlapPaths' in json));
});

test('overlap alone is informational, not a failing check', t => {
  const { write, run, human } = fixture(t);
  write('a.txt', 'draft');
  run(0, 'save');
  assert.doesNotMatch(human(0, 'en_US'), /a\.txt|handoff diff/);
  write('a.txt', 'edited');
  assert.match(human(0, 'en_US'), /Pass[\s\S]*a\.txt.*Unfinished at handoff/);
});
