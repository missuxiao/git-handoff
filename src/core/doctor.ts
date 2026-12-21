import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { inspectCheckpoints } from './checkpoint.js';
import { guardIssue } from './save-lock.js';
import { repository } from './git.js';

type Counts = ReturnType<typeof inspectCheckpoints>['counts'];
type Check = { name: string; ok: boolean; message: string; counts?: Counts; reason?: string };

function lockState(gitDir: string) {
  const dir = join(gitDir, 'git-handoff');
  const storage = lstatSync(dir, { throwIfNoEntry: false });
  if (storage && !storage.isDirectory()) throw new Error('Invalid storage directory.');
  const lock = storage && lstatSync(join(dir, 'save.lock'), { throwIfNoEntry: false, bigint: true });
  const guard = storage && lstatSync(join(dir, 'save.guard'), { throwIfNoEntry: false, bigint: true });
  const issue = storage && guardIssue(dir, guard);
  const identity = (s: typeof lock) => s ? [s.dev, s.ino, s.ctimeNs].join(':') : '';
  return { locked: !!lock, issue, fingerprint: [identity(lock), identity(guard), issue].join('|') };
}

function describeLock({ locked, issue }: ReturnType<typeof lockState>): Check {
  const name = 'save.lock';
  if (issue) {
    return { name, ok: false, reason: issue, message: issue === 'INVALID_GUARD'
      ? 'save.guard 类型、链接数或大小异常。请暂停写入并保留现场。 / Invalid save.guard type, link count or size. Pause writes and preserve the files.'
      : '检测到 save.guard 附属文件。请暂停写入并保留现场。 / Found a save.guard sidecar. Pause writes and preserve the files.' };
  }
  return { name, ok: !locked, message: locked
    ? '检测到保存锁，请等待保存结束并重新检查 / Wait for saves to finish. Check for an interrupted save if the lock persists.'
    : '未检测到保存锁文件 / No save.lock file detected.' };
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
    const lock = describeLock(before);
    checks.push(lock);
    // Two observations can detect a moving target, not prove the absence of writers.
    const first = inspectCheckpoints(repo);
    const second = inspectCheckpoints(repo);
    let after: ReturnType<typeof lockState>;
    try {
      after = lockState(repo.gitDir);
    } catch (error) {
      lock.ok = false;
      lock.reason = 'INSPECTION_FAILED';
      lock.message = '无法复核保存锁，请检查存储权限 / Cannot recheck the save lock. Check storage permissions.';
      throw error;
    }
    const lockChanged = before.fingerprint !== after.fingerprint;
    if (lockChanged) {
      lock.ok = false;
      lock.reason = 'STATE_CHANGED';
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
