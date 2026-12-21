import { resolveCheckpoint } from './checkpoint.js';
import { finishComparison, git } from './git.js';

export interface Change {
  path: string;
  status: string;
}

function changes(root: string, baseline: string, staged: boolean): Change[] {
  // A rename is reported as deletion + addition so that neither path is hidden.
  const fields = git(root, [
    'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-relative', '--name-status', '-z',
    ...(staged ? ['--cached'] : []), baseline, '--',
  ]).split('\0');
  const result: Change[] = [];
  for (let i = 0; i < fields.length - 1; i += 2) {
    const status = fields[i];
    const path = fields[i + 1];
    if (!status || !path) throw new Error('Malformed Git diff output.');
    result.push({ path, status });
  }
  return result;
}

export async function compare(cwd: string, id?: string) {
  const point = await resolveCheckpoint(cwd, id, 'compare');
  const delta = diffFromCheckpoint(point);
  return { point, delta, paths: changedPaths(delta) };
}

export async function diff(cwd: string, id?: string) {
  const { point, delta, paths } = await compare(cwd, id);
  return { ...delta, overlapPaths: overlappingPaths(point, paths) };
}

export async function diffStats(cwd: string, id?: string) {
  const { point, delta, paths } = await compare(cwd, id);
  return {
    files: paths.size, staged: delta.staged.length, working: delta.working.length,
    addedUntracked: delta.addedUntracked.length, removedUntracked: delta.removedUntracked.length,
    overlaps: overlappingPaths(point, paths).length,
  };
}

export function changedPaths(delta: ReturnType<typeof diffFromCheckpoint>) {
  const changed = new Set<string>();
  for (const layer of [delta.staged, delta.working]) for (const { path } of layer) changed.add(path);
  for (const layer of [delta.addedUntracked, delta.removedUntracked]) for (const path of layer) changed.add(path);
  return changed;
}

export function overlappingPaths(point: Awaited<ReturnType<typeof resolveCheckpoint>>, changed: Set<string>) {
  const overlap = new Set<string>();
  // A staged draft can exist even when the saved working file matches HEAD.
  // Compare immutable trees, not the current index, to find both kinds of draft.
  if (changed.size && point.oid !== point.head) {
    for (const tree of [point.indexOid, point.oid]) {
      const names = git(point.worktree, [
        'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-relative', '--name-only', '-z',
        point.head, tree, '--',
      ]);
      for (const path of names.split('\0')) if (changed.has(path)) overlap.add(path);
      if (overlap.size === changed.size) break;
    }
  }
  return [...overlap].sort();
}

export function diffFromCheckpoint(checkpoint: Awaited<ReturnType<typeof resolveCheckpoint>>) {
  const root = checkpoint.worktree;
  const staged = changes(root, checkpoint.indexOid, true);
  const working = changes(root, checkpoint.oid, false);
  const before = new Set(checkpoint.untracked);
  const { paths, current } = finishComparison(root, checkpoint.gitDir);
  const after = new Set(paths);
  if (current.head !== checkpoint.head || current.branch !== checkpoint.branch || current.root !== root ||
      current.gitDir !== checkpoint.gitDir || current.indexDigest !== checkpoint.indexDigest) {
    throw new Error('Repository changed during diff. Retry without concurrent edits.');
  }
  return {
    id: checkpoint.id, shortId: checkpoint.shortId, label: checkpoint.label,
    staged,
    working,
    addedUntracked: [...after].filter(path => !before.has(path)),
    removedUntracked: [...before].filter(path => !after.has(path)),
  };
}
