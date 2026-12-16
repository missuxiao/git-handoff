import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { list } from './checkpoint.js';
import { repository } from './git.js';

type Check = { name: string; ok: boolean; message: string };

/** Inspect the current worktree without creating storage, clearing locks or repairing refs. */
export async function doctor(cwd: string): Promise<{ ok: boolean; checks: Check[] }> {
  const checks: Check[] = [];
  let repo: ReturnType<typeof repository>;
  try {
    repo = repository(cwd);
    checks.push({ name: 'repository', ok: true, message: '工作树受支持 / Supported Git worktree.' });
  } catch (error) {
    // repository() provides fixed diagnostics; never print raw filesystem errors or Git output.
    const detail = error instanceof Error && !('code' in error) && !('path' in error)
      ? error.message : 'Check Git installation, permissions and repository state.';
    return { ok: false, checks: [{ name: 'repository', ok: false, message: `检查仓库状态 / ${detail}` }] };
  }

  try {
    const dir = join(repo.gitDir, 'git-handoff');
    const storage = lstatSync(dir, { throwIfNoEntry: false });
    // Do not follow a redirected storage directory or infer staleness from a PID.
    if (storage && !storage.isDirectory()) throw new Error('Invalid storage directory.');
    const locked = storage && lstatSync(join(dir, 'save.lock'), { throwIfNoEntry: false });
    checks.push({ name: 'save.lock', ok: !locked, message: locked
      ? '检测到保存锁，请等待保存结束并重新检查 / Wait for saves to finish. Check for an interrupted save if the lock persists.'
      : '无保存锁 / No save lock.' });
  } catch {
    checks.push({ name: 'save.lock', ok: false, message: '检查存储目录和权限 / Check storage directory and permissions.' });
  }

  try {
    const points = await list(repo.root);
    checks.push({ name: 'checkpoints', ok: true, message: `可读取的检查点 / Readable checkpoints: ${points.length}` });
  } catch {
    checks.push({ name: 'checkpoints', ok: false,
      message: '暂停保存，检查仓库位置、元数据和引用 / Pause saves and check repository location, metadata and refs/git-handoff/.' });
  }
  return { ok: checks.every(check => check.ok), checks };
}
