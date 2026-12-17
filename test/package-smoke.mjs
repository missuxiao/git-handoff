// Run after the build. Exercise the actual tarball, not a link to the source checkout.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'handoff smoke '));
const win = process.platform === 'win32';
const bin = join(temp, 'node_modules', '.bin');
const repo = join(temp, 'checkout');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(git_|npm_config_|path$)/i.test(key)));
Object.assign(env, {
  PATH: `${bin}${delimiter}${process.env.PATH}`,
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(temp, 'absent-config'),
  GIT_CEILING_DIRECTORIES: temp, npm_config_cache: join(temp, 'cache'),
  npm_config_userconfig: join(temp, 'empty-npmrc'), npm_config_update_notifier: 'false',
});
function run(cwd, file, ...args) {
  return execFileSync(file, args, { cwd, env, encoding: 'utf8', windowsHide: true });
}
function npm(cwd, ...args) {
  // Invoke bundled npm directly on Windows; neither paths nor filenames go through cmd.
  const cli = win ? [process.execPath, process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')] : ['npm'];
  return run(cwd, ...cli, '--offline', '--ignore-scripts', '--no-fund', '--no-audit', ...args);
}
try {
  const [pack] = JSON.parse(npm(root, 'pack', '--json', '--pack-destination', temp));
  const packed = new Set(pack.files.map(file => file.path));
  for (const required of ['docs/demo.gif', 'docs/ja.md', 'docs/zh-CN.md', 'dist/src/commands/diagnostics.js']) {
    assert.ok(packed.has(required), 'Missing release file: ' + required);
  }
  for (const file of pack.files) {
    assert.doesNotMatch(file.path, /(^|\/)(?:\.local|\.git|PrivateMemory|node_modules)(\/|$)/i);
    if (file.path.startsWith('dist/')) {
      assert.match(file.path, /^dist\/(bin|src)\/.+\.js$/);
      const source = file.path.slice(5, -3) + '.ts';
      assert.ok(existsSync(join(root, source)), `Stale build output: ${file.path}`);
    }
    if (file.path.endsWith('.md')) {
      const markdown = readFileSync(join(root, file.path), 'utf8');
      for (const [, target] of markdown.matchAll(/\]\(([^\s)]+)\)/g)) {
        if (/^(https?:|mailto:|#)/i.test(target)) continue;
        const relative = posix.join(posix.dirname(file.path), target.split('#')[0]);
        assert.ok(packed.has(relative), `Broken local link in ${file.path}: ${target}`);
      }
    }
    assert.doesNotMatch(file.path, /(^|\/)(?:\.gitignore|\.npmignore|AGENTS\.md|HANDOFF\.md)$/i);
  }
  writeFileSync(join(temp, 'package.json'), '{"private":true}');
  const entry = npm(temp, 'exec', '--yes', `--package=${join(temp, pack.filename)}`, '--', 'handoff', 'welcome');
  assert.match(entry, /handoff save/);
  assert.doesNotMatch(entry, /[╭█\x1b]/);
  const json = npm(temp, 'exec', '--yes', `--package=${join(temp, pack.filename)}`, '--', 'handoff', 'welcome', '--json');
  assert.equal(JSON.parse(json).name, 'Git Handoff');
  npm(temp, 'install', '--no-save', `./${pack.filename}`);
  mkdirSync(repo);
  const git = (...args) => run(repo, 'git', ...args);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Smoke');
  git('config', 'user.email', 'smoke@example.invalid');
  const file = join(repo, 'sample.txt');
  writeFileSync(file, 'initial');
  git('add', 'sample.txt');
  git('commit', '-qm', 'initial');
  for (const name of ['handoff', 'git-handoff']) {
    assert.ok(existsSync(join(bin, win ? `${name}.cmd` : name)), `Missing installed ${name}`);
    // Only these fixed executable names and literal flags reach the Windows shim.
    const help = win ? run(repo, 'cmd.exe', '/d', '/c', name, '--help') : run(repo, name, '--help');
    assert.match(help, /Git Handoff/i);
  }
  assert.match(git('handoff', 'welcome'), /handoff save/);
  assert.deepEqual(git('status', '--porcelain'), '');
  const saved = JSON.parse(git('handoff', 'save', 'smoke', '--scope', 'sample.txt', '--json'));
  assert.match(saved.shortId, /^[a-f0-9]{4}$/);
  assert.ok(saved.id);
  writeFileSync(file, 'edited');
  const delta = JSON.parse(git('handoff', 'diff', saved.shortId, '--json'));
  const plan = JSON.parse(git('handoff', 'rollback', saved.shortId, '--dry-run', '--json'));
  assert.equal(plan.dryRun, true);
  assert.ok(plan.actions.some(a => a.path === 'sample.txt' && a.action === 'restore'));
  assert.equal(delta.id, saved.id);
  assert.deepEqual(delta.working.map(change => change.path), ['sample.txt']);
  assert.deepEqual(delta.staged, []);
  assert.equal(delta.shortId, saved.shortId);
  assert.equal(JSON.parse(git('handoff', 'check', '--json')).ok, true);
  writeFileSync(join(repo, 'yarn.lock'), 'demo');
  const review = spawnSync('git', ['handoff', 'check', saved.shortId, '--json'], {
    cwd: repo, env, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(review.status, 1, review.stderr);
  assert.deepEqual(JSON.parse(review.stdout).outOfScopePaths, ['yarn.lock']);
  assert.deepEqual(JSON.parse(review.stdout).protectedPaths, ['yarn.lock']);
  console.log('Offline package smoke passed: handoff, git-handoff, git handoff.');
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
