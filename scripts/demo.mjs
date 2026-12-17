// Run after `npm run build`. All edits below belong to a disposable Git checkout.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), 'handoff-demo-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
env.GIT_CONFIG_NOSYSTEM = '1';
env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
env.GIT_CEILING_DIRECTORIES = tmpdir();
const opts = { cwd, env, encoding: 'utf8', stdio: 'pipe', windowsHide: true };
const git = (...args) => execFileSync('git', args, opts);

function handoff(...args) {
  const json = args.includes('--json');
  if (!json) console.log(`\n$ handoff ${args.join(' ')}`);
  const result = spawnSync(process.execPath, [cli, ...args], opts);
  if (result.error) throw result.error;
  if (!json) process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  assert.equal(result.status, args[0] === 'check' ? 1 : 0, `Unexpected exit for ${args[0]}`);
  return json ? JSON.parse(result.stdout) : result.stdout + result.stderr;
}

try {
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Demo');
  git('config', 'user.email', 'demo@example.invalid');
  git('config', 'core.autocrlf', 'false');
  const file = join(cwd, 'button.txt');
  writeFileSync(file, 'Go\n');
  git('add', 'button.txt');
  git('commit', '-qm', 'Initial button');
  const head = git('rev-parse', 'HEAD');
  writeFileSync(file, 'Save\n');
  git('add', 'button.txt');
  writeFileSync(file, 'Save draft\n');

  console.log('临时仓库 / Demo repo: button.txt · 上次提交 / HEAD “Go” → 暂存 / Staged “Save” → 工作区 / Working “Save draft”');
  const saved = handoff('save', 'before-edit', '--scope', 'button.txt');
  const listed = handoff('list');
  const [point] = handoff('list', '--json');
  assert.match(point.shortId, /^[a-f0-9]{4}$/);
  assert.ok(saved.includes(point.shortId) && listed.includes(point.shortId));
  console.log('\n保存后还没动文件 / No edits since save');
  const baseline = handoff('diff', point.shortId);
  assert.match(baseline, /Staged: 0\s+工作区 \/ Working: 0/);
  assert.doesNotMatch(baseline, /Changed before and after handoff|button\.txt|[Uu]ntracked:/);
  assert.equal(git('show', ':button.txt'), 'Save\n');
  assert.equal(readFileSync(file, 'utf8'), 'Save draft\n');

  console.log('\n交接后 / After handoff: button.txt → “Save changes” + .github/workflows/demo.yml');
  writeFileSync(file, 'Save changes\n');
  const workflow = '.github/workflows/demo.yml';
  mkdirSync(join(cwd, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(cwd, workflow), '# Demo only\n');
  const changes = handoff('diff', point.shortId);
  assert.match(changes, /Changed before and after handoff: 1\s+! "button.txt"/);
  assert.ok(changes.includes('button.txt') && changes.includes(workflow));
  assert.ok(handoff('check', point.shortId).includes(workflow));
  const report = handoff('check', point.shortId, '--json');
  assert.deepEqual(report.protectedPaths, [workflow]);
  assert.deepEqual(report.outOfScopePaths, [workflow]);
  const preview = handoff('rollback', point.shortId, '--dry-run');
  assert.ok(preview.includes('button.txt') && preview.includes(workflow));
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('show', ':button.txt'), 'Save\n');
  assert.equal(readFileSync(file, 'utf8'), 'Save changes\n');
  assert.equal(readFileSync(join(cwd, workflow), 'utf8'), '# Demo only\n');
  assert.equal(git('ls-files', '--others', '--exclude-standard').trimEnd(), workflow);
  console.log('\n工作流受保护且超出范围，文件未被改写。/ check exited 1: workflow protected and out of scope. Files unchanged.');
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
}
