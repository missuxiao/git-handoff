import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('setup skips a ZIP, never edits a parent checkout and stays idempotent in a clone', t => {
  const root = mkdtempSync(join(tmpdir(), 'handoff setup '));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'absent-config'), GIT_CEILING_DIRECTORIES: tmpdir() });
  const cwd = join(root, 'zip');
  mkdirSync(join(cwd, 'scripts'), { recursive: true });
  const script = join(cwd, 'scripts', 'setup-local.mjs');
  copyFileSync(new URL('../scripts/setup-local.mjs', import.meta.url), script);
  const init = dir => execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env });
  const setup = () => {
    const result = spawnSync(process.execPath, [script], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return result.stdout;
  };
  assert.match(setup(), /skip/i);
  assert.deepEqual(readdirSync(cwd), ['scripts']);
  init(root);
  const exclusions = dir => {
    const file = join(dir, '.git', 'info', 'exclude');
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  };
  const parent = exclusions(root);
  assert.match(setup(), /skip/i);
  assert.equal(exclusions(root), parent);
  init(cwd);
  assert.match(setup(), /added: 4/);
  const first = exclusions(cwd);
  assert.match(first, /\/node_modules\//);
  assert.match(setup(), /added: 0/);
  assert.equal(exclusions(cwd), first);
  assert.equal(exclusions(root), parent);
});
