import { slowSave } from './slow-save.mjs';
// Run after the build. Exercise the actual tarball, not a link to the source checkout.
import { contract } from './contract.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const core = ['git-source', 'places', 'receipt', 'recover', 'snapshot', 'vault', 'vault-io'];
  for (const required of ['dist/src/commands/progress-worker.js', 'docs/demo.gif', 'docs/ja.md', 'docs/zh-CN.md', 'dist/src/commands/diagnostics.js',
    'dist/src/commands/rescue.js', ...core.map(name => `dist/src/core/${name}.js`)]) {
    assert.ok(packed.has(required), 'Missing release file: ' + required);
  }
  for (const file of pack.files) {
    assert.doesNotMatch(file.path, /(^|\/)(?:\.local|\.git|PrivateMemory|node_modules)(\/|$)/i);
    // Catch misplaced vault, checkpoint and receipt data even inside packaged documentation.
    assert.doesNotMatch(file.path, /(^|\/)(?:\.handoff-vault|\.handoff-incomplete|\.pending-[a-f0-9]+|.*\.handoff\.json)$/i);
    assert.doesNotMatch(file.path, /(^|\/)(?:blob-[a-f0-9]{64}\.z|(?:point-)?[a-f0-9]{24}\.json|\.env(?:\..*)?|\.npmrc)$/i);
    if (file.path.startsWith('dist/')) {
      assert.match(file.path, /^dist\/(bin|src)\/.+\.js$/);
      const source = file.path.slice(5, -3) + '.ts';
      assert.ok(existsSync(join(root, source)), `Stale build output: ${file.path}`);
    }
    if (file.path.endsWith('.md')) {
      const markdown = readFileSync(join(root, file.path), 'utf8');
      const images = [];
      for (const [, src] of markdown.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
        if (/^https?:/i.test(src)) continue;
        const asset = posix.join(posix.dirname(file.path), src.split('#')[0]);
        images.push(asset);
        assert.ok(packed.has(asset), 'Missing guide image: ' + asset);
      }
      if (['README.md', 'docs/ja.md', 'docs/zh-CN.md'].includes(file.path)) {
        assert.ok(images.includes('docs/handoff.svg'));
        assert.ok(images.some(asset => /^docs\/keeper-[a-f0-9]+\.svg$/.test(asset)));
      }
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
  git('config', 'maintenance.auto', 'false');
  git('config', 'gc.auto', '0');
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
  assert.equal(git('handoff', '--version').trim(), pack.version);
  assert.deepEqual(git('status', '--porcelain'), '');
  const saved = JSON.parse(git('handoff', 'save', 'smoke', '--scope', 'sample.txt', '--json'));
  assert.match(saved.shortId, /^[a-f0-9]{4}$/);
  assert.ok(saved.id);
  assert.equal(JSON.parse(git('handoff', 'coverage', '--json')).points[0].status, 'unchecked');
  assert.ok(![...packed].some(path => /generation-lab|stripe-codec|protection-lab/.test(path)));
  // Git intercepts a leading --help. Exercise locale selection on a real subcommand.
  assert.match(git('handoff', 'history', '--file', 'sample.txt', '--lang', 'zh'), /工作区.*暂存区/);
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
  assert.deepEqual(JSON.parse(git('handoff', 'diff', '--name-only', '--json')), ['sample.txt']);
  assert.equal(JSON.parse(git('handoff', 'diff', '--stat', '--json')).files, 1);
  function quiet(status, id = saved.shortId) {
    const check = spawnSync('git', ['handoff', 'check', id, '--max-files', '5', '--quiet'], {
      cwd: repo, env, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(check.status, status, check.stderr);
    assert.equal(check.stdout, '');
    if (status === 2) assert.ok(check.stderr.trim());
    else assert.equal(check.stderr, '');
  }
  quiet(0);
  quiet(2, 'not-an-id');
  writeFileSync(join(repo, 'yarn.lock'), 'demo');
  quiet(1);
  const review = spawnSync('git', ['handoff', 'check', saved.shortId, '--json'], {
    cwd: repo, env, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(review.status, 1, review.stderr);
  assert.deepEqual(JSON.parse(review.stdout).outOfScopePaths, ['yarn.lock']);
  assert.deepEqual(JSON.parse(review.stdout).protectedPaths, ['yarn.lock']);

  // Compare every byte in this tiny checkout (including Git refs and the raw index).
  function checkout() {
    const files = new Map();
    for (const entry of readdirSync(repo, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      if (entry.isFile()) files.set(path, readFileSync(path));
    }
    return files;
  }
  const before = checkout();
  const vault = join(temp, 'smoke vault');
  const out = join(temp, 'restored copy');
  const invoke = (cwd, ...args) => JSON.parse(run(cwd, 'git', 'handoff', ...args, '--json'));
  function publish(cwd, target, ...args) {
    const preview = invoke(cwd, ...args);
    assert.equal(preview.dryRun, true);
    assert.equal(existsSync(target), false);
    assert.ok(preview.token);
    const result = invoke(cwd, ...args, '--confirm', preview.token);
    assert.equal(result.dryRun, false);
    assert.equal(result.id, saved.id);
    assert.equal(result.verified, true);
    return result;
  }
  const backup = publish(repo, vault, 'backup', saved.shortId, '--vault', vault);
  const coverage = spawnSync('git', ['handoff', 'coverage', '--vault', vault, '--json'], {
    cwd: repo, env, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(coverage.status, 1, coverage.stderr);
  assert.equal(JSON.parse(coverage.stdout).points[0].status, 'verified');
  assert.match(backup.sha256, /^[a-f0-9]{64}$/);
  // Verify, export and audit outside any repository using only the installed package.
  const source = [saved.id, '--vault', vault, '--expect', backup.sha256];
  assert.equal(invoke(temp, 'history', '--file', 'sample.txt', '--vault', vault, '--verify')[0].working, 'verified');
  assert.equal(invoke(temp, 'doctor', '--vault', vault).ok, true);
  assert.equal(invoke(temp, 'verify', ...source).verified, true);
  const copy = publish(temp, out, 'recover', ...source, '--layer', 'working', '--tree', '--out', out);
  assert.deepEqual(readdirSync(out), ['sample.txt']);
  assert.equal(readFileSync(join(out, 'sample.txt'), 'utf8'), 'initial');
  assert.match(copy.receiptSha256, /^[a-f0-9]{64}$/);
  const audit = invoke(temp, 'audit', '--out', out, '--expect', copy.receiptSha256);
  assert.equal(audit.verified, true);
  assert.equal(audit.id, saved.id);
  assert.equal(audit.sha256, copy.sha256);
  contract({ repo, saved, delta, report: JSON.parse(review.stdout), vault, out, copy });
  assert.deepEqual(checkout(), before);
  // The progress worker loads dynamically. Exercise the installed CLI with a
  // simulated terminal and a slow snapshot, after the read-only assertions.
  const installed = join(temp, 'node_modules', 'git-handoff', 'dist', 'bin', 'cli.js');
  const slow = slowSave(installed, { cwd: repo, env }, ['--lang', 'en']);
  assert.equal(slow.status, 0, slow.stderr);
  assert.match(slow.stderr, /2\/4.*snapshot.*\ds/);
  assert.match(slow.stderr, /\r +\r$/);
  console.log('Offline package smoke passed: handoff, git-handoff, git handoff; summaries, quiet 0/1/2, backup, verify, recover, audit.');
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
