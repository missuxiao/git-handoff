import { type BigIntStats, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { git, repository } from './git.js';
import { INCOMPLETE, MARKER, portableName, sha256 } from './snapshot.js';

const invalid = 'Use an absolute path with an existing, trusted parent outside Git.';
export const changed = 'Preview changed. Start over.';

export function fileStamp(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.mode, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

// Remember the first observation, including absence, for the duration of one
// scan. This narrows concurrent edit races; it is not a filesystem snapshot.
export function fileWatch() {
  const before = new Map<string, string>();
  const stamp = (path: string, stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })) =>
    stat ? fileStamp(stat) : 'missing';
  function watch(path: string, stat?: BigIntStats) {
    if (!before.has(path)) before.set(path, stamp(path, stat));
  }
  function check(reason = changed) {
    for (const [path, saved] of before) if (stamp(path) !== saved) throw new Error(reason);
  }
  return { watch, check };
}

export function directoryId(folder: string) {
  const stat = lstatSync(folder, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n) throw new Error(invalid);
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

export function gitContext(cwd: string) {
  const repo = repository(cwd);
  const common = git(repo.root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).replace(/\r?\n$/, '');
  const roots = [repo.root, repo.gitDir, common].map(path => realpathSync(path));
  return { ...repo, roots };
}

function checkDirectory(dir: string, allowVault = false) {
  const has = (name: string) => !!lstatSync(join(dir, name), { throwIfNoEntry: false });
  if (basename(dir).toLowerCase() === '.git' || has('.git') ||
      (has('HEAD') && ((has('objects') && has('refs')) || has('commondir')))) throw new Error(invalid);
  if (has(INCOMPLETE) || (!allowVault && has(MARKER))) throw new Error('Choose a directory outside backups and unfinished exports.');
}

export function location(value: string, kind: 'new' | 'vault' | 'read', roots: string[] = []) {
  const name = basename(value);
  if (!isAbsolute(value) || !portableName(name) || /[\\/]$/.test(value) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value))) throw new Error(invalid);
  let parent;
  try {
    parent = realpathSync(dirname(value));
  } catch {
    throw new Error(invalid);
  }
  const out = join(parent, name);
  if (roots.some(root => inside(root, out))) throw new Error(invalid);
  for (let dir = parent; ; dir = dirname(dir)) {
    checkDirectory(dir);
    if (dirname(dir) === dir) break;
  }
  const stat = lstatSync(out, { throwIfNoEntry: false });
  if (stat && kind === 'new') throw new Error('Destination exists. Nothing overwritten.');
  if (kind === 'read') {
    if (!stat || !(stat.isFile() || stat.isDirectory())) throw new Error(invalid);
  } else if (stat) {
    if (!stat.isDirectory()) throw new Error(invalid);
    checkDirectory(out, true);
  }
  return { out, parentId: directoryId(parent), folderId: stat?.isDirectory() ? directoryId(out) : undefined };
}

export function confirmation(binding: unknown, supplied?: string) {
  const token = sha256(JSON.stringify(binding)).slice(0, 24);
  if (supplied !== undefined && supplied !== token) throw new Error('Confirmation does not match this preview.');
  return token;
}
