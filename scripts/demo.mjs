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
  console.log(`\n$ handoff ${args.join(' ')}`);
  const result = spawnSync(process.execPath, [cli, ...args], opts);
  if (result.error) throw result.error;
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  assert.equal(result.status, args[0] === 'check' ? 1 : 0, `Unexpected exit for ${args[0]}`);
  return result.stdout + result.stderr;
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

  console.log('临时仓库 / Demo repo: button.txt → staged “Save”, working “Save draft”');
  const saved = handoff('save', 'before-edit');
  const listed = handoff('list');
  const [point] = JSON.parse(execFileSync(process.execPath, [cli, 'list', '--json'], opts));
  assert.match(point.shortId, /^[a-f0-9]{4}$/);
  assert.ok(saved.includes(point.shortId) && listed.includes(point.shortId));
  assert.equal(readFileSync(file, 'utf8'), 'Save draft\n');

  console.log('\n模拟编辑 / Simulated edits: button.txt + a new workflow');
  writeFileSync(file, 'Save changes\n');
  const workflow = '.github/workflows/demo.yml';
  mkdirSync(join(cwd, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(cwd, workflow), '# Demo only\n');
  const changes = handoff('diff', point.shortId);
  assert.match(changes, /Changed before and after handoff: 1\s+! "button.txt"/);
  assert.ok(changes.includes('button.txt') && changes.includes(workflow));
  assert.ok(handoff('check', point.shortId).includes(workflow));
  const preview = handoff('rollback', point.shortId, '--dry-run');
  assert.ok(preview.includes('button.txt') && preview.includes(workflow));
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('show', ':button.txt'), 'Save\n');
  assert.equal(readFileSync(file, 'utf8'), 'Save changes\n');
  assert.equal(git('ls-files', '--others', '--exclude-standard').trimEnd(), workflow);
  console.log('\n预期结果 / Expected: check returned 1. Review the workflow before committing.');
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
}
