// Run after npm run build. Only the disposable project and its copies are auto-confirmed.
import { language } from '../dist/src/commands/text.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const zh = language() === 'zh';
const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));
let stage = zh ? '创建临时项目' : 'creating the temporary project';

function demo(root) {
  const repo = join(root, 'project');
  const vault = join(root, 'vault');
  const moved = join(root, 'moved vault');
  mkdirSync(repo);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'absent'), GIT_CEILING_DIRECTORIES: root });
  const online = { cwd: repo, env, encoding: 'utf8', stdio: 'pipe', windowsHide: true };
  const git = (...args) => execFileSync('git', args, online).trimEnd();
  const run = (opts, ...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--json'], opts));

  function confirmed(opts, command, id, ...args) {
    const plan = run(opts, command, id, ...args);
    assert.equal(plan.dryRun, true);
    assert.equal(plan.id, id);
    assert.ok(plan.token);
    if (plan.out) assert.equal(existsSync(plan.out), false);
    const result = run(opts, command, id, ...args, '--confirm', plan.token);
    assert.equal(result.id, id);
    assert.equal(result.dryRun, false);
    assert.equal(result.verified, true);
    return result;
  }

  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Demo');
  git('config', 'user.email', 'demo@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('config', 'maintenance.auto', 'false');
  const button = join(repo, 'button.txt');
  const binary = Buffer.from([0, 255, 1]);
  writeFileSync(button, 'A');
  writeFileSync(join(repo, 'asset.bin'), binary);
  git('add', '--', 'button.txt', 'asset.bin');
  git('commit', '-qm', 'Base');
  writeFileSync(button, 'B');
  git('add', '--', 'button.txt');
  writeFileSync(button, 'C');
  writeFileSync(join(repo, 'private.txt'), 'untracked draft');
  console.log(zh ? '临时项目 · button.txt：提交 A → 暂存 B → 工作区 C。另有二进制文件和未跟踪的草稿。'
    : 'Temporary project · button.txt: committed A → staged B → working C, plus a binary and an untracked draft.');

  stage = zh ? '保存和备份' : 'saving and backing up';
  function snapshot(label) {
    const point = run(online, 'save', label);
    const backup = confirmed(online, 'backup', point.id, '--vault', vault);
    assert.match(backup.sha256, /^[a-f0-9]{64}$/);
    return backup;
  }
  const first = snapshot('first');
  writeFileSync(button, 'D');
  const second = snapshot('second');
  assert.equal(second.storedObjects, 1);
  assert.equal(second.reusedObjects, 2);
  assert.equal(git('show', ':button.txt'), 'B');
  assert.equal(readFileSync(button, 'utf8'), 'D');
  assert.equal(readFileSync(join(repo, 'private.txt'), 'utf8'), 'untracked draft');
  console.log(zh ? `save → backup · 工作区从 C 改成 D。第二次备份新增 ${second.storedObjects} 份内容，复用 ${second.reusedObjects} 份。`
    : `save → backup · Changed C to D. Second backup: ${second.storedObjects} new object, ${second.reusedObjects} reused.`);

  stage = zh ? '移走原仓库并禁用 Git' : 'moving the project and disabling Git';
  renameSync(vault, moved);
  renameSync(repo, join(root, 'project-away'));
  const isolated = Object.fromEntries(Object.entries(env).filter(([key]) => !/^path$/i.test(key)));
  isolated.PATH = join(root, 'empty-path');
  mkdirSync(isolated.PATH);
  const offline = { ...online, cwd: root, env: isolated };
  assert.equal(spawnSync('git', ['--version'], offline).error?.code, 'ENOENT');

  stage = zh ? '离线列出和校验备份' : 'listing and verifying offline backups';
  const points = run(offline, 'list', '--vault', moved);
  assert.deepEqual(points.map(p => p.id).sort(), [first.id, second.id].sort());
  const ids = new Map(points.map(p => [p.id, p.shortId]));
  for (const point of [first, second]) {
    const result = run(offline, 'verify', ids.get(point.id), '--vault', moved, '--expect', point.sha256);
    assert.equal(result.verified, true);
    assert.equal(result.id, point.id);
  }
  const labels = `C (${ids.get(first.id)}) / D (${ids.get(second.id)})`;
  console.log(zh ? `list → verify · 备份已迁移，原仓库已移走，Git 不可用。${labels} 均通过 SHA-256 校验。`
    : `list → verify · Backup relocated, project moved away, Git unavailable. ${labels} passed SHA-256 verification.`);

  stage = zh ? '另存和核对回执' : 'exporting and checking receipts';
  function copy(layer, name, ...selection) {
    const out = join(root, name);
    const result = confirmed(offline, 'recover', first.id, '--vault', moved, '--expect', first.sha256,
      '--layer', layer, ...selection, '--out', out);
    assert.match(result.receiptSha256, /^[a-f0-9]{64}$/);
    const audit = run(offline, 'audit', '--out', out, '--expect', result.receiptSha256);
    assert.equal(audit.verified, true);
    assert.equal(audit.id, first.id);
    assert.equal(audit.layer, layer);
    return out;
  }
  const tree = copy('working', 'earlier', '--tree');
  const staged = copy('staged', 'staged.txt', '--file', 'button.txt');
  assert.equal(readFileSync(join(tree, 'button.txt'), 'utf8'), 'C');
  assert.deepEqual(readFileSync(join(tree, 'asset.bin')), binary);
  assert.equal(existsSync(join(tree, 'private.txt')), false);
  assert.equal(readFileSync(staged, 'utf8'), 'B');
  console.log(zh ? 'recover → audit · 从第一次备份另存出工作区 C 和暂存版 B。二进制逐字节一致，两份回执均通过。'
    : 'recover → audit · Exported working C and staged B from the first backup. Binary matched byte for byte; both receipts passed.');
  console.log(zh ? '未跟踪的草稿不在备份里。备份未加密，请放在可信位置。'
    : 'The untracked draft was not backed up. Backups are not encrypted; store them somewhere trusted.');
}

try {
  const root = mkdtempSync(join(resolve(tmpdir()), 'handoff-rescue-'));
  try {
    demo(root);
    stage = zh ? '清理临时项目' : 'cleaning up';
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
} catch {
  console.error(zh ? `演示失败：${stage}。` : `Demo failed while ${stage}.`);
  process.exitCode = 1;
}
