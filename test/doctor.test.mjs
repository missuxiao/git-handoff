import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff doctor '));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
  env.GIT_CEILING_DIRECTORIES = tmpdir();
  const opts = { cwd, env, encoding: 'utf8', stdio: 'pipe' };
  const git = (...args) => execFileSync('git', args, opts).trimEnd();
  const diagnose = expectedFailure => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, 'doctor', '--json'], opts);
    assert.equal(status, expectedFailure ? 2 : 0, stdout + stderr);
    assert.ok(!(stdout + stderr).includes(basename(cwd)), 'diagnostic leaked repository path');
    assert.doesNotMatch(stdout + stderr, /private-label|private-lock/);
    const report = JSON.parse(stdout);
    assert.equal(report.ok, !expectedFailure);
    assert.ok(report.checks.every(c => typeof c.ok === 'boolean' && c.message.length > 0));
    if (expectedFailure) assert.ok(report.checks.some(c => c.name === expectedFailure && !c.ok));
    else assert.ok(report.checks.length >= 3 && report.checks.every(c => c.ok));
  };
  const init = () => {
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial', '--allow-empty');
  };
  const save = () => JSON.parse(execFileSync(process.execPath, [cli, 'save', 'private-label', '--json'], opts));
  return { init, git, diagnose, save, dir: join(cwd, '.git', 'git-handoff') };
}

test('doctor rejects unsupported repositories and never initializes checkpoint storage', t => {
  const { git, init, diagnose, dir } = fixture(t);
  diagnose('repository');
  init();
  diagnose();
  assert.equal(existsSync(dir), false);
  git('switch', '-q', '--detach', 'HEAD');
  diagnose('repository');
  assert.equal(existsSync(dir), false);
});

test('doctor reports a save lock without reading or removing it', t => {
  const { init, diagnose, save, dir } = fixture(t);
  init();
  save();
  diagnose();
  const lock = join(dir, 'save.lock');
  writeFileSync(lock, 'private-lock');
  diagnose('save.lock');
  assert.equal(readFileSync(lock, 'utf8'), 'private-lock');
});

test('doctor reports a missing checkpoint ref without repairing or removing its metadata', t => {
  const { git, init, diagnose, save, dir } = fixture(t);
  init();
  const { id, oid } = save();
  const file = join(dir, `${id}.json`);
  const original = readFileSync(file, 'utf8');
  git('update-ref', '-d', `refs/git-handoff/${id}`, oid);
  diagnose('checkpoints');
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.equal(git('for-each-ref', 'refs/git-handoff/'), '');
});
