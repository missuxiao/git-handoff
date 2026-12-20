import { basename } from 'node:path/posix';
import { outsideScope } from './scope.js';
import { compare, overlappingPaths } from './diff.js';

const lockfiles = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml']);

function isProtected(path: string): boolean {
  // Git paths use forward slashes on all platforms. Only the root workflows directory is special.
  const file = basename(path);
  return path.startsWith('.github/workflows/') || lockfiles.has(file) || file === '.env' ||
    (file.startsWith('.env.') && file !== '.env.example');
}

export async function check(cwd: string, id?: string, includeOverlap = true, maxFiles = 20) {
  const { point, delta, paths } = await compare(cwd, id);
  const protectedPaths = [...paths].filter(isProtected).sort();
  const outOfScopePaths = point.scopes ? outsideScope(paths, point.scopes) : [];
  const overLimit = paths.size > maxFiles;
  const report = {
    id: delta.id, shortId: delta.shortId, label: delta.label,
    ok: !overLimit && protectedPaths.length === 0 && outOfScopePaths.length === 0,
    ...(point.scopes ? { scopes: point.scopes, outOfScopePaths } : {}),
    files: paths.size, protectedPaths, overLimit, maxFiles,
  };
  return {
    report,
    overlapPaths: includeOverlap ? overlappingPaths(point, paths) : [],
    hasUntracked: point.untracked.length > 0 || delta.addedUntracked.length > 0,
  };
}
