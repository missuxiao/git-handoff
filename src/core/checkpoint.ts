import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { normalizeScopes, validStoredScopes } from './scope.js';
import { lockError, resumeInterruptedRead, withGuard } from './save-lock.js';
import { git, repository, repositoryWithIndex, untracked } from './git.js';

type Repo = ReturnType<typeof repository>;
export interface Checkpoint {
  version: 1 | 2;
  scopes?: string[];
  id: string;
  label: string;
  createdAt: string;
  head: string;
  branch: string;
  worktree: string;
  oid: string;
  indexOid: string;
  untracked: string[];
}

const name = 'git-handoff';
const refs = `refs/${name}/`;
const scopeLength = 8;
const idPattern = /^[a-f0-9]{24}$/;
const labelPattern = /^[^\p{Cc}\p{Cf}]{0,160}$/u;
const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Refs are shared by worktrees; metadata is not. Prefix the random ID so we
// can distinguish orphaned refs in this checkout from other worktrees' refs.
function prefix(repo: Repo): string {
  return createHash('sha256').update(repo.gitDir).digest('hex').slice(0, scopeLength);
}

function storage(repo: Repo): string {
  const dir = join(repo.gitDir, name);
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('Invalid checkpoint directory.');
  return dir;
}

function verifySnapshot(repo: Repo, point: Checkpoint): void {
  const current = repository(repo.root);
  if (current.root !== repo.root || current.head !== repo.head || current.branch !== repo.branch || current.gitDir !== repo.gitDir ||
      JSON.stringify(untracked(repo.root)) !== JSON.stringify(point.untracked)) {
    throw new Error('Repository changed during save. Retry with no concurrent edits.');
  }
  const diff = ['diff', '--quiet', '--no-ext-diff', '--no-textconv'];
  git(repo.root, [...diff, point.oid, '--']);
  git(repo.root, [...diff, '--cached', point.indexOid, '--']);
}

function writeNew(file: string, data: string) {
  // A failed exclusive open must never remove another save's lock or record.
  const fd = openSync(file, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    unlinkSync(file);
    throw error;
  }
}

function syncDirectory(path: string) {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

const uncertain = 'Checkpoint may exist. Cannot confirm disk sync. Run handoff doctor and handoff list before retrying.';

function removeMarker(path: string, mayBePublished: boolean, syncParent?: string) {
  try {
    unlinkSync(path);
    if (mayBePublished && syncParent && process.platform === 'linux') syncDirectory(syncParent);
  } catch (error) {
    if (mayBePublished) throw new Error(uncertain);
    throw error;
  }
}

// Git flushes file data before renaming the ref. On Linux also persist the
// directory entries. Linked worktrees share refs but have private metadata.
function flushPublication(repo: Repo, dir: string) {
  try {
    const common = resolve(repo.root, git(repo.root, ['rev-parse', '--git-common-dir'], true).replace(/\n$/, ''));
    // Reftable keeps its transaction in a different directory.
    const tables = join(common, 'reftable');
    const loose = join(common, 'refs', name);
    const hasTables = lstatSync(tables, { throwIfNoEntry: false })?.isDirectory();
    if (hasTables) syncDirectory(tables);
    if (!hasTables || lstatSync(loose, { throwIfNoEntry: false })) syncDirectory(loose);
    syncDirectory(join(common, 'refs'));
    syncDirectory(common);
    syncDirectory(dir);
    if (repo.gitDir !== common) syncDirectory(repo.gitDir);
  } catch {
    throw new Error(uncertain);
  }
}

export async function save(cwd: string, label = '', requestedScopes: string[] = [], report?: (stage: number) => void): Promise<Checkpoint & { shortId: string }> {
  const scopes = normalizeScopes(requestedScopes);
  if (!labelPattern.test(label)) throw new Error('Label must be at most 160 characters without control characters.');
  const repo = repository(cwd);
  const dir = storage(repo);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return withGuard(dir, marker => saveLocked(repo, dir, label, scopes, marker, report));
}

function saveLocked(repo: Repo, dir: string, label: string, scopes: string[], reading?: string, report?: (stage: number) => void) {
  const lock = join(dir, 'save.lock');
  let marked = false;
  let mayBePublished = false;
  try {
    if (reading) resumeInterruptedRead(dir, reading, () => scan(repo, () => {}));
    // Interrupted comparisons need a complete lock owner, even after a crash.
    writeNew(lock, String(process.pid));
  } catch {
    throw new Error(lockError);
  }
  try {
    // An incomplete old record would make even a new checkpoint unreadable.
    const existing: Pick<Checkpoint, 'id'>[] = [];
    const read = <T>(action: () => T) => {
      if (!reading) return action();
      linkSync(lock, reading);
      marked = true;
      try {
        // Persist the proof before starting a potentially long read. A cut
        // here must not leave just the PID file on Linux.
        if (process.platform === 'linux') syncDirectory(dir);
        return action();
      } finally {
        unlinkSync(reading);
        marked = false;
        if (process.platform === 'linux') syncDirectory(dir);
      }
    };
    const paths = read(() => {
      scan(repo, ({ id }) => existing.push({ id }));
      return untracked(repo.root);
    });
    const id = prefix(repo) + randomBytes(8).toString('hex');
    report?.(1);
    const stash = git(repo.root, ['stash', 'create']).trim();
    // A clean checkout has no stash object; HEAD may itself be a merge.
    let indexOid = repo.head;
    if (stash) {
      const parents = git(repo.root, ['show', '-s', '--format=%P', stash]).trim().split(' ');
      if (parents.length !== 2 || parents[0] !== repo.head || !oidPattern.test(parents[1])) {
        throw new Error('Snapshot parent mismatch. Retry with no concurrent edits.');
      }
      indexOid = parents[1];
    }
    const point: Checkpoint = {
      // Older clients must reject scoped records rather than silently skipping review.
      ...(scopes.length ? { version: 2 as const, scopes } : { version: 1 as const }),
      id, label, createdAt: new Date().toISOString(), head: repo.head,
      branch: repo.branch, worktree: repo.root, oid: stash || repo.head, indexOid, untracked: paths,
    };
    report?.(2);
    read(() => verifySnapshot(repo, point));
    report?.(3);
    const file = join(dir, `${id}.json`);
    // A killed writer can leave the lock and a partial pending file. Readers
    // only see complete JSON. Linking also preserves exclusive creation.
    const pending = join(dir, id + '.pending');
    writeNew(pending, JSON.stringify(point));
    try {
      linkSync(pending, file);
      let lostResponse = false;
      try {
        git(repo.root, ['update-ref', '--no-deref', refs + id, point.oid, '']);
      } catch (error) {
        // Git can commit the ref before its process exits abnormally. Only
        // discard our metadata when a fresh strict inventory proves absence.
        let present: boolean;
        try {
          present = references(repo).records.has(id);
        } catch {
          mayBePublished = true;
          throw new Error(uncertain);
        }
        if (!present) {
          unlinkSync(file);
          throw error;
        }
        lostResponse = true;
      }
      mayBePublished = true;
      if (process.platform === 'linux') flushPublication(repo, dir);
      if (lostResponse) throw new Error(uncertain);
    } finally {
      removeMarker(pending, mayBePublished);
    }
    return { ...point, shortId: shortId(id, existing) };
  } finally {
    if (!marked) removeMarker(lock, mayBePublished, dir);
  }
}

const invalidMessage = 'Incomplete or invalid checkpoint. Check local metadata, repository location and refs/git-handoff/.';

const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });

function parseMetadata(data: Buffer, id: string, repo: Repo): Checkpoint | undefined {
  let p: Checkpoint;
  try {
    p = JSON.parse(decoder.decode(data));
  } catch {
    return undefined;
  }
  if (!p || !(p.version === 1 && p.scopes === undefined || p.version === 2 && validStoredScopes(p.scopes)) ||
      p.id !== id || p.worktree !== repo.root ||
      typeof p.label !== 'string' || !labelPattern.test(p.label) || typeof p.branch !== 'string' ||
      typeof p.createdAt !== 'string' || !Number.isFinite(Date.parse(p.createdAt)) ||
      new Date(p.createdAt).toISOString() !== p.createdAt ||
      ![p.head, p.oid, p.indexOid].every(s => typeof s === 'string' && oidPattern.test(s)) ||
      !Array.isArray(p.untracked) || !p.untracked.every(s => typeof s === 'string' && s && !s.includes('\0'))) return undefined;
  return p;
}

function matchesReference(p: Checkpoint, reference: string): boolean {
  const [oid, type, parents, symref] = reference.split('\t');
  return type === 'commit' && !symref && oid === p.oid &&
    (p.oid === p.head ? p.indexOid === p.head : parents === `${p.head} ${p.indexOid}`);
}

function references(repo: Repo, includeBranch = false) {
  const records = new Map<string, string>();
  let branchOid: string | undefined;
  const format = '%(refname)%09%(objectname)%09%(objecttype)%09%(parent)%09%(symref)';
  const pattern = refs + prefix(repo);
  const output = git(repo.root, ['for-each-ref', `--format=${format}`, pattern + '*',
    ...(includeBranch ? [repo.branch] : [])]);
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    const ref = line.slice(0, tab);
    if (includeBranch && ref === repo.branch) {
      if (branchOid !== undefined) throw new Error('Duplicate branch entry.');
      branchOid = line.slice(tab + 1).split('\t', 1)[0];
      continue;
    }
    if (tab < 0 || !ref.startsWith(pattern)) throw new Error('Unexpected Git reference.');
    records.set(line.slice(refs.length, tab), line.slice(tab + 1));
  }
  return { records, branchOid };
}

function metadataEntries(dir: string) {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory()) throw new Error('Invalid checkpoint directory.');
  return readdirSync(dir).filter(entry => entry.endsWith('.json')).sort();
}

// A writer links the flushed file before creating its ref. Only a comparison
// by full ID may pass one unrelated, intact pair of names in this window.
function linkedPending(dir: string, id: string) {
  const lock = join(dir, 'save.lock');
  const marker = lstatSync(lock, { throwIfNoEntry: false });
  if (!marker?.isFile() || marker.size > 10 || !/^[1-9]\d*$/.test(readFileSync(lock, 'utf8'))) return false;
  const pending = lstatSync(join(dir, id + '.pending'), { bigint: true, throwIfNoEntry: false });
  const record = lstatSync(join(dir, id + '.json'), { bigint: true });
  return pending?.isFile() && record.isFile() && record.nlink === 2n && pending.nlink === 2n &&
    record.ino !== 0n && record.ino === pending.ino && record.dev === pending.dev;
}

function scan(repo: Repo, visit: ((point: Checkpoint) => void) | 'diagnose', comparisonId?: string,
  records = references(repo).records) {
  const diagnostic = visit === 'diagnose';
  const dir = storage(repo);
  const worktreePrefix = prefix(repo);
  const counts = { valid: 0, metadataOnly: 0, refOnly: 0, invalidMetadata: 0, invalidPair: 0 };
  const digest = diagnostic ? createHash('sha256').update(JSON.stringify([...records])) : undefined;
  for (const entry of metadataEntries(dir)) {
    const id = entry.slice(0, -5);
    const file = join(dir, entry);
    const regular = idPattern.test(id) && id.startsWith(worktreePrefix) && lstatSync(file).isFile();
    const data = regular ? readFileSync(file) : null;
    digest?.update(JSON.stringify([entry, data?.length]));
    if (data) digest?.update(data);
    const point = data === null ? undefined : parseMetadata(data, id, repo);
    const ref = records.get(id);
    records.delete(id);
    if (!point) counts.invalidMetadata++;
    else if (!ref) {
      counts.metadataOnly++;
      if (comparisonId && id !== comparisonId && counts.metadataOnly === 1 && linkedPending(dir, id)) {
        // Retain the reserved ID for short-ID collision checks.
        if (!diagnostic) visit(point);
        continue;
      }
    }
    else if (!matchesReference(point, ref)) counts.invalidPair++;
    else {
      counts.valid++;
      if (!diagnostic) visit(point);
      continue;
    }
    if (!diagnostic) throw new Error(invalidMessage);
  }
  if (!diagnostic && records.size) throw new Error('Missing checkpoint metadata. Inspect local checkpoint storage.');
  for (const [id, ref] of records) {
    const [oid, type, , symref] = ref.split('\t');
    if (idPattern.test(id) && oidPattern.test(oid) && type === 'commit' && !symref) counts.refOnly++;
    else counts.invalidPair++;
  }
  return { counts, fingerprint: digest?.digest('hex') };
}

export function inspectCheckpoints(repo: Repo) {
  return scan(repo, 'diagnose');
}

function readAll<T extends Pick<Checkpoint, 'createdAt'>>(repo: Repo, project: (point: Checkpoint) => T) {
  const result: T[] = [];
  scan(repo, point => result.push(project(point)));
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function list(cwd: string): Promise<Checkpoint[]> {
  return readAll(repository(cwd), p => p);
}

// A checkpoint starts with the same eight worktree digits for every local
// record. Abbreviate only the random suffix, preserving full IDs for storage.
const shortPattern = /^[a-f0-9]{4,16}$/;

export function shortId(id: string, points: readonly Pick<Checkpoint, 'id'>[]): string {
  const suffix = id.slice(scopeLength);
  let length = 4;
  for (const point of points) {
    if (point.id === id) continue;
    const other = point.id.slice(scopeLength);
    while (length < suffix.length && other.startsWith(suffix.slice(0, length))) length++;
  }
  return suffix.slice(0, length);
}

// In sorted order, only immediate neighbours can share the longest prefix.
export function withShortIds<T extends Pick<Checkpoint, 'id'>>(points: T[]) {
  const sorted = [...points].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ids = new Map(sorted.map((point, i) => [point.id,
    shortId(point.id, sorted.slice(Math.max(0, i - 1), i + 2))]));
  return points.map(p => ({ ...p, shortId: ids.get(p.id)! }));
}

function matches(repo: Repo, point: Pick<Checkpoint, 'head' | 'branch'>) {
  return point.head === repo.head && point.branch === repo.branch;
}

export function checkpointMenu(cwd: string, detail: 'full' | 'summary' = 'full') {
  return checkpointInventory(repository(cwd), detail);
}

export function checkpointInventory(repo: Repo, detail: 'full' | 'summary') {
  const points = withShortIds(readAll(repo, point => {
    if (detail === 'full') return point;
    const { untracked, ...summary } = point;
    return summary;
  }));
  const [first, second] = points.filter(p => matches(repo, p));
  const current = first?.createdAt === second?.createdAt ? undefined : first;
  return points.map(p => ({ ...p, isDefault: p === current, available: matches(repo, p) }));
}

function selectCheckpoint(cwd: string, id?: string, mode: 'strict' | 'compare' = 'strict') {
  const key = id?.toLowerCase();
  if (key !== undefined && !idPattern.test(key) && !shortPattern.test(key)) {
    throw new Error('Invalid checkpoint ID. Use a 4–16 digit short ID or the full 24 hex digits.');
  }
  let inventory: Map<string, string> | undefined;
  const repo = repositoryWithIndex(cwd, mode === 'compare' ? current => {
    const { records, branchOid } = references(current, true);
    inventory = records;
    return branchOid;
  } : undefined);
  // Validate the entire inventory. Keep only IDs and the current best match.
  // Explicit IDs must be unique across branches before checking availability.
  const all: Pick<Checkpoint, 'id'>[] = [];
  let point: Checkpoint | undefined;
  let ambiguous = false;
  scan(repo, p => {
    all.push({ id: p.id });
    if (key !== undefined) {
      if (p.id !== key && !p.id.slice(scopeLength).startsWith(key)) return;
      ambiguous = point !== undefined;
      point = p;
    } else if (matches(repo, p)) {
      if (!point || p.createdAt > point.createdAt) {
        point = p;
        ambiguous = false;
      } else if (p.createdAt === point.createdAt) ambiguous = true;
    }
  }, mode === 'compare' && key && idPattern.test(key) ? key : undefined, inventory);
  if (ambiguous) throw new Error(key === undefined ? 'Ambiguous latest checkpoint. Specify an ID.' :
    'Ambiguous checkpoint ID. Run handoff list for a longer ID.');
  return { repo, all, point };
}

// Only explicitly named, read-only exports may cross a branch or HEAD change.
// Keep the same worktree, reference/metadata validation and short-ID uniqueness.
export function historicalCheckpoint(cwd: string, id: string) {
  const { all, point } = selectCheckpoint(cwd, id ?? '');
  if (!point) throw new Error('No matching checkpoint in this worktree. Run handoff list.');
  return { ...point, shortId: shortId(point.id, all) };
}

export async function resolveCheckpoint(cwd: string, id?: string, mode: 'strict' | 'compare' = 'strict') {
  const { repo, all, point } = selectCheckpoint(cwd, id, mode);
  if (!point || !matches(repo, point)) throw new Error('No matching checkpoint for this worktree, branch and HEAD. Run handoff list or handoff save.');
  return { ...point, shortId: shortId(point.id, all), gitDir: repo.gitDir, indexDigest: repo.indexDigest };
}
