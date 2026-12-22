import { type BigIntStats, closeSync, lstatSync, openSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { isBuiltin } from 'node:module';

export const lockError = 'Cannot acquire save.lock. Check directory permissions and other saves.';

function usesLegacyLock() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return !isBuiltin('node:sqlite') || major === 22 && minor < 13 || major === 23 && minor < 4;
}

// Shared read-only check. Never open the guard or probe the OS lock in doctor.
export function guardIssue(dir: string, stat: BigIntStats | undefined) {
  // The fallback never creates the guard and inspects it only if present.
  if (!stat && usesLegacyLock()) return undefined;
  if (stat && (!stat.isFile() || stat.nlink !== 1n || stat.size !== 0n)) return 'INVALID_GUARD';
  if (readdirSync(dir).some(name => name.startsWith('save.guard-'))) return 'GUARD_SIDECAR';
  return undefined;
}

// Keep a stable, empty file for SQLite's OS byte-range locks. Never replace
// it or open an existing database, journal or link as a guard.
function guardFile(dir: string, create: boolean) {
  const file = join(dir, 'save.guard');
  if (create) {
    try {
      closeSync(openSync(file, 'wx', 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const s = lstatSync(file, { bigint: true });
  if (guardIssue(dir, s)) throw new Error(lockError);
  // A different inode has a different OS lock. Never use the old inode's
  // recovery proof, even if the replacement has the same name and size.
  const marker = s.ino ? join(dir, `save.reading-${s.dev}-${s.ino}`) : undefined;
  return { file, marker };
}

// Scope experimental SQLite warnings to the short-lived lock worker. No
// database rows, lock server, polling or process-wide warning overrides.
export async function withGuard<T>(dir: string, work: (marker?: string) => T): Promise<T> {
  if (usesLegacyLock()) {
    if (lstatSync(join(dir, 'save.guard'), { throwIfNoEntry: false })) guardFile(dir, false);
    return work();
  }
  let worker: Worker;
  let guard: ReturnType<typeof guardFile>;
  try {
    guard = guardFile(dir, true);
    worker = new Worker(new URL('./lock-worker.js', import.meta.url), {
      workerData: guard.file, execArgv: ['--disable-warning=ExperimentalWarning'],
    });
  } catch {
    throw new Error(lockError);
  }
  return new Promise<T>((resolve, reject) => {
    let result: { value: T } | undefined;
    let failure: unknown;
    worker.once('error', () => reject(new Error(lockError)));
    worker.once('message', (ready: boolean) => {
      try {
        if (!ready || guardFile(dir, false).marker !== guard.marker) throw new Error(lockError);
        result = { value: work(guard.marker) };
      } catch (error) {
        failure = error;
      } finally {
        worker.postMessage('release');
      }
    });
    worker.once('exit', code => {
      if (failure) reject(failure);
      else if (code || !result) reject(new Error(lockError));
      else resolve(result.value);
    });
  });
}

// A legacy PID file alone never authorizes takeover. A second hard link is
// present only while the previous guarded writer was doing read-only work.
export function resumeInterruptedRead(dir: string, marker: string, verify: () => void) {
  const lock = join(dir, 'save.lock');
  const proof = lstatSync(marker, { bigint: true, throwIfNoEntry: false });
  if (!proof) return;
  const owner = lstatSync(lock, { bigint: true });
  if (!proof.isFile() || !owner.isFile() || !owner.ino || proof.ino !== owner.ino ||
      owner.dev !== proof.dev || proof.nlink !== 2n || owner.nlink !== 2n || owner.size > 10n ||
      !/^[1-9]\d*$/.test(readFileSync(lock, 'utf8')) || readdirSync(dir).some(n => n.endsWith('.pending'))) {
    throw new Error(lockError);
  }
  verify();
  unlinkSync(marker);
  unlinkSync(lock);
}
