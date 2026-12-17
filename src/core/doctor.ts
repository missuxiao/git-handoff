import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { inspectCheckpoints } from './checkpoint.js';
import { repository } from './git.js';

type Counts = ReturnType<typeof inspectCheckpoints>['counts'];
type Check = { name: string; ok: boolean; message: string; counts?: Counts; reason?: string };

function lockState(gitDir: string) {
  const dir = join(gitDir, 'git-handoff');
  const storage = lstatSync(dir, { throwIfNoEntry: false });
  if (storage && !storage.isDirectory()) throw new Error('Invalid storage directory.');
  const lock = storage && lstatSync(join(dir, 'save.lock'), { throwIfNoEntry: false, bigint: true });
  return lock ? `${lock.dev}:${lock.ino}:${lock.ctimeNs}` : undefined;
}

function describe(counts: Counts): Check {
  const { valid, metadataOnly, refOnly, invalidMetadata, invalidPair } = counts;
  const ok = !(metadataOnly || refOnly || invalidMetadata || invalidPair);
  const zh = `可读取的检查点：${valid}`;
  const en = `Readable checkpoints: ${valid}`;
  const detail = ok ? `${zh} / ${en}` :
    `${zh}；仅元数据 ${metadataOnly}，仅引用 ${refOnly}，元数据无效 ${invalidMetadata}，配对异常 ${invalidPair}。请等待保存结束再复查。 / ` +
    `${en}; metadata only: ${metadataOnly}, ref only: ${refOnly}, invalid metadata: ${invalidMetadata}, invalid pair: ${invalidPair}. Recheck after saves finish.`;
  return { name: 'checkpoints', ok, counts, message: detail };
}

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
    const before = lockState(repo.gitDir);
    const lock: Check = { name: 'save.lock', ok: !before, message: before
      ? '检测到保存锁，请等待保存结束并重新检查 / Wait for saves to finish. Check for an interrupted save if the lock persists.'
      : '无保存锁 / No save lock.' };
    checks.push(lock);
    // Two observations can detect a moving target, not prove the absence of writers.
    const first = inspectCheckpoints(repo);
    const second = inspectCheckpoints(repo);
    const lockChanged = before !== lockState(repo.gitDir);
    if (lockChanged) {
      lock.ok = false;
      lock.message = '检查期间保存锁已变化，请稍后复查 / Save lock changed during inspection. Retry later.';
    }
    if (lockChanged || first.fingerprint !== second.fingerprint) {
      checks.push({ name: 'checkpoints', ok: false, reason: 'STATE_CHANGED',
        message: '检查期间记录或锁已变化，请稍后重试 / Records or lock changed during inspection. Retry later.' });
    } else {
      checks.push(describe(second.counts));
    }
  } catch {
    if (checks.length === 1) {
      checks.push({ name: 'save.lock', ok: false, message: '检查存储目录和权限 / Check storage directory and permissions.' });
    }
    checks.push({ name: 'checkpoints', ok: false, reason: 'INSPECTION_FAILED',
      message: '无法完整检查，请核对存储权限和 Git 引用 / Inspection incomplete. Check storage permissions and Git refs.' });
  }
  return { ok: checks.every(check => check.ok), checks };
}
