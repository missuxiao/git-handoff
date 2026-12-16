import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, untracked } from './git.js';

type Repo = ReturnType<typeof repository>;
export interface Checkpoint {
  version: 1;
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
const idPattern = /^[a-f0-9]{24}$/;
const labelPattern = /^[^\p{Cc}\p{Cf}]{0,160}$/u;
const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Refs are shared by worktrees; metadata is not. Prefix the random ID so we
// can distinguish orphaned refs in this checkout from other worktrees' refs.
function prefix(repo: Repo): string {
  return createHash('sha256').update(repo.gitDir).digest('hex').slice(0, 8);
}

function storage(repo: Repo): string {
  const dir = join(repo.gitDir, name);
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('Invalid checkpoint directory.');
  return dir;
}

function verifySnapshot(repo: Repo, point: Checkpoint): void {
  const current = repository(repo.root);
  if (current.head !== repo.head || current.branch !== repo.branch || current.gitDir !== repo.gitDir ||
      JSON.stringify(untracked(repo.root)) !== JSON.stringify(point.untracked)) {
    throw new Error('Repository changed during save. Retry with no concurrent edits.');
  }
  const diff = ['diff', '--quiet', '--no-ext-diff', '--no-textconv'];
  git(repo.root, [...diff, point.oid, '--']);
  git(repo.root, [...diff, '--cached', point.indexOid, '--']);
}

export async function save(cwd: string, label = ''): Promise<Checkpoint> {
  if (!labelPattern.test(label)) throw new Error('Label must be at most 160 characters without control characters.');
  const repo = repository(cwd);
  const dir = storage(repo);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, 'save.lock');
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
  } catch {
    throw new Error('Cannot acquire save.lock. Check directory permissions and other saves.');
  }
  try {
    // An incomplete old record would make even a new checkpoint unreadable.
    readAll(repo);
    const id = prefix(repo) + randomBytes(8).toString('hex');
    const paths = untracked(repo.root);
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
      version: 1, id, label, createdAt: new Date().toISOString(), head: repo.head,
      branch: repo.branch, worktree: repo.root, oid: stash || repo.head, indexOid, untracked: paths,
    };
    verifySnapshot(repo, point);
    const file = join(dir, `${id}.json`);
    writeFileSync(file, JSON.stringify(point), { flag: 'wx', mode: 0o600, flush: true });
    try {
      git(repo.root, ['update-ref', '--no-deref', refs + id, point.oid, '']);
    } catch (error) {
      unlinkSync(file);
      throw error;
    }
    return point;
  } finally {
    unlinkSync(lock);
  }
}

function load(file: string, id: string, repo: Repo, reference: string | undefined): Checkpoint {
  const invalid = new Error('Incomplete or invalid checkpoint. Check local metadata, repository location and refs/git-handoff/.');
  if (!idPattern.test(id) || !id.startsWith(prefix(repo)) || !reference || !lstatSync(file).isFile()) throw invalid;
  let p: Checkpoint;
  try {
    p = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw invalid;
  }
  if (!p || p.version !== 1 || p.id !== id || p.worktree !== repo.root ||
      typeof p.label !== 'string' || !labelPattern.test(p.label) || typeof p.branch !== 'string' ||
      typeof p.createdAt !== 'string' || !Number.isFinite(Date.parse(p.createdAt)) ||
      new Date(p.createdAt).toISOString() !== p.createdAt ||
      ![p.head, p.oid, p.indexOid].every(s => typeof s === 'string' && oidPattern.test(s)) ||
      !Array.isArray(p.untracked) || !p.untracked.every(s => typeof s === 'string' && s && !s.includes('\0'))) throw invalid;
  const [oid, type, parents, symref] = reference.split('\t');
  if (type !== 'commit' || symref || oid !== p.oid ||
      (p.oid === p.head ? p.indexOid !== p.head : parents !== `${p.head} ${p.indexOid}`)) throw invalid;
  return p;
}

function readAll(repo: Repo): Checkpoint[] {
  const dir = storage(repo);
  const result: Checkpoint[] = [];
  const records = new Map<string, string>();
  const format = '%(refname)%09%(objectname)%09%(objecttype)%09%(parent)%09%(symref)';
  const output = git(repo.root, ['for-each-ref', `--format=${format}`, `${refs}${prefix(repo)}*`]);
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    records.set(line.slice(refs.length, tab), line.slice(tab + 1));
  }
  for (const entry of existsSync(dir) ? readdirSync(dir) : []) {
    if (!entry.endsWith('.json')) continue;
    const id = entry.slice(0, -5);
    result.push(load(join(dir, entry), id, repo, records.get(id)));
    records.delete(id);
  }
  if (records.size) throw new Error('Missing checkpoint metadata. Inspect local checkpoint storage.');
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function list(cwd: string): Promise<Checkpoint[]> {
  return readAll(repository(cwd));
}

export async function resolveCheckpoint(cwd: string, id?: string): Promise<Checkpoint> {
  if (id !== undefined && !idPattern.test(id)) throw new Error('Invalid checkpoint ID.');
  const repo = repository(cwd);
  const matches = readAll(repo).filter(p => p.head === repo.head && p.branch === repo.branch &&
    (id === undefined || id === p.id));
  const [point, next] = matches;
  if (!point) throw new Error('No matching checkpoint for this worktree, branch and HEAD.');
  if (point.createdAt === next?.createdAt) throw new Error('Ambiguous latest checkpoint. Specify an ID.');
  return point;
}
