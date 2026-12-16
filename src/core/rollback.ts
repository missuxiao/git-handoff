import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { resolveCheckpoint } from './checkpoint.js';
import { diffFromCheckpoint, type Change } from './diff.js';
import { git } from './git.js';

type Action = {
  path: string;
  layer: 'staged' | 'working';
  action: 'restore' | 'recreate' | 'remove' | 'blocked';
  reason?: string;
};

// ls-tree and ls-files --stage both start with mode and separate the path with
// the first tab. Preserve all other tabs, whitespace and newlines in paths.
function modes(output: string) {
  const files = new Map<string, string>();
  for (const entry of output.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab < 6) throw new Error('Cannot inspect Git file modes.');
    files.set(entry.slice(tab + 1), entry.slice(0, 6));
  }
  return files;
}

// Walk one component at a time. Never follow a symlink or read the contents
// of a file that occupies a deleted, untracked or ignored path.
function inspect(root: string, path: string): 'file' | 'missing' | 'unsafe' {
  const parts = path.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /^\.git$/i.test(part) || /[\\:]/.test(part)) return 'unsafe';
    if (process.platform === 'win32' && (/[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))) return 'unsafe';
  }
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = join(current, part);
    try {
      const stat = lstatSync(current, { throwIfNoEntry: false });
      if (!stat) return 'missing';
      if (stat.isSymbolicLink()) return 'unsafe';
      if (i === parts.length - 1) return stat.isFile() ? 'file' : 'unsafe';
      if (!stat.isDirectory()) return 'unsafe';
    } catch {
      return 'unsafe';
    }
  }
  return 'unsafe';
}

/** Read-only overview, not an executable restore plan or authorization to write. */
export async function previewRollback(cwd: string, id?: string) {
  const point = await resolveCheckpoint(cwd, id);
  const delta = diffFromCheckpoint(point);
  const root = point.worktree;
  const index = modes(git(root, ['ls-files', '--stage', '-z']));
  const tree = (oid: string) => modes(git(root, ['ls-tree', '-r', '-z', oid]));
  const staged = tree(point.indexOid);
  const working = point.oid === point.indexOid ? staged : tree(point.oid);
  const targets = { staged, working };
  // A new index entry may be the only copy of that version. Comparing only
  // against the checkpoint cannot tell whether it also exists on disk.
  const unstaged = new Set(git(root, [
    'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-relative', '--name-only', '-z', '--',
  ]).split('\0'));
  // A tracked file can be missing from disk and still obstruct another path
  // in the index. Check both file -> directory and directory -> file cases.
  const directories = new Set<string>();
  for (const path of index.keys()) {
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      directories.add(path.slice(0, i));
    }
  }

  function plan({ path, status }: Change, layer: Action['layer']): Action {
    const blocked = (reason: string): Action => ({ layer, path, action: 'blocked', reason });
    if (directories.has(path)) return blocked('Index directory occupies the file path.');
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      if (index.has(path.slice(0, i))) return blocked('Index file occupies a parent directory.');
    }
    const state = inspect(root, path);
    if (state === 'unsafe') return blocked('Unsafe path, file/directory collision or symbolic link.');
    if (status === 'A' && layer === 'working') return blocked('Keep added working file; never delete it.');
    if (status === 'D' && state !== 'missing') return blocked('Deleted path is occupied; do not overwrite it.');
    if (status === 'M' && layer === 'working' && state !== 'file') return blocked('Working path changed during preview.');
    for (const mode of [index.get(path), targets[layer].get(path)]) {
      if (mode && mode !== '100644' && mode !== '100755') return blocked('Non-regular Git entry.');
    }
    if (status === 'A') {
      if (state !== 'file' || unstaged.has(path)) {
        return blocked('Staged version may be the only copy. Back it up before unstaging.');
      }
      return { layer, path, action: 'remove', reason: 'Index only; keep working file.' };
    }
    if (status === 'D') return { layer, path, action: 'recreate' };
    if (status === 'M') return { layer, path, action: 'restore' };
    return blocked('Unsupported change or file type change.');
  }

  const actions = [
    ...delta.staged.map(change => plan(change, 'staged')),
    ...delta.working.map(change => plan(change, 'working')),
  ];
  const warnings: string[] = [];
  if (actions.some(a => a.action === 'blocked')) warnings.push('Some paths require manual review.');
  if (point.untracked.length || delta.addedUntracked.length) {
    warnings.push('Untracked files are names only; contents cannot be restored.');
  }
  return { ...delta, dryRun: true as const, actions, warnings };
}
