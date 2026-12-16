import { resolveCheckpoint } from './checkpoint.js';
import { git, repository, untracked } from './git.js';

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

export async function diff(cwd: string, id?: string) {
  return diffFromCheckpoint(await resolveCheckpoint(cwd, id));
}

export function diffFromCheckpoint(checkpoint: Awaited<ReturnType<typeof resolveCheckpoint>>) {
  const root = checkpoint.worktree;
  const staged = changes(root, checkpoint.indexOid, true);
  const working = changes(root, checkpoint.oid, false);
  const before = new Set(checkpoint.untracked);
  const after = new Set(untracked(root));
  const current = repository(root);
  if (current.head !== checkpoint.head || current.branch !== checkpoint.branch || current.root !== root) {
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
