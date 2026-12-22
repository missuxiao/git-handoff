import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Call Git without a shell. Preserve whitespace, including NUL-terminated paths. */
export function git(cwd: string, args: string[], strict = false): string {
  const output = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(gitBytes(cwd, args, undefined, strict));
  // Only inspect options. A literal path after -- may itself be named "-z".
  const end = args.indexOf('--');
  const nul = args.indexOf('-z');
  if (nul >= 0 && (end < 0 || nul < end) && output && !output.endsWith('\0')) {
    throw new Error('Incomplete Git path listing.');
  }
  return output;
}

export function gitBytes(cwd: string, args: string[], input?: Buffer, strict = false): Buffer {
  let output: Buffer;
  try {
    // Only snapshot writers need to flush newly created objects and refs.
    const snapshot = args[0] === 'stash' && args[1] === 'create';
    const flush = snapshot || args[0] === 'update-ref';
    const argv = ['--no-pager', '--no-replace-objects', '-c', 'color.ui=false',
      ...(flush ? ['-c', 'core.fsync=all', '-c', 'core.fsyncMethod=fsync'] : []), ...args];
    const options = {
      cwd, input,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
      stdio: 'pipe' as const,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    };
    if (strict || args[0] === 'for-each-ref') {
      // Git can skip broken refs with a warning and still exit successfully.
      const env = Object.fromEntries(Object.entries(options.env).filter(([key]) => !/^GIT_TRACE/i.test(key)));
      const result = spawnSync('git', argv, { ...options, env });
      if (result.error) throw result.error;
      if (result.status !== 0 || result.stderr.length) throw new Error('Incomplete reference inventory.');
      output = result.stdout;
    } else {
      try {
        output = execFileSync('git', argv, options);
      } catch (error) {
        // Git for Windows can silently exit 1 after a same-content rewrite.
        // Only retry snapshot creation: no ref has been published, and the
        // caller still validates both layers and HEAD before publication.
        const failure = error as Partial<import('node:child_process').SpawnSyncReturns<Buffer>>;
        if (!snapshot || args.length !== 2 || failure.status !== 1 || failure.signal !== null ||
            failure.stdout?.length !== 0 || failure.stderr?.length !== 0) throw error;
        output = execFileSync('git', argv, options);
      }
    }
  } catch (error) {
    // stderr can contain paths or even contents. Do not expose it in the CLI.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new Error('Git or working directory not found.');
    if (code === 'ENOBUFS') throw new Error('Git output exceeds 64 MiB.');
    if (args[0] === 'stash') throw new Error('Git snapshot failed. Check Git identity and index state.');
    throw new Error(`Git ${args[0]} failed.`);
  }
  return output;
}

// A rooted Windows path without a drive can silently resolve on the wrong disk.
// Leave network paths to the original single-query reader.
function localAbsolute(path: string) {
  return process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(path) : isAbsolute(path);
}

function privateDir(cwd: string) {
  return resolve(git(cwd, ['rev-parse', '--absolute-git-dir']).replace(/\n$/, ''));
}

function identity(cwd: string) {
  // Git prints paths with LF delimiters, but LF itself is legal in POSIX
  // paths. Only use a complete, unambiguous reply; never trim path bytes.
  try {
    // Ask Git to warn even if the user suppresses ambiguous-ref warnings.
    // A detached, ambiguous or unborn HEAD takes the independent queries.
    const output = git(cwd, ['-c', 'core.warnAmbiguousRefs=true', 'rev-parse', '--show-toplevel',
      '--absolute-git-dir', 'HEAD^{commit}', '--symbolic-full-name', 'HEAD'], true);
    const [root, dir, head, branch, end, extra] = output.split('\n', 6);
    if (end === '' && extra === undefined && !/[\r\0]/.test(output) &&
        branch.startsWith('refs/heads/') && branch !== 'refs/heads/' && branch !== 'refs/heads/HEAD' &&
        localAbsolute(root) && localAbsolute(dir) && oidPattern.test(head) && !/^0+$/.test(head)) {
      return { root: resolve(root), gitDir: resolve(dir), head, branch };
    }
  } catch {
    // Retry separately for precise diagnostics, including an unborn HEAD.
  }
  let root: string;
  try {
    root = resolve(git(cwd, ['rev-parse', '--show-toplevel']).replace(/\n$/, ''));
  } catch {
    throw new Error('Cannot open Git working tree. Check Git installation and repository.');
  }
  const gitDir = privateDir(cwd);
  try {
    const head = git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
    return { root, gitDir, head };
  } catch {
    throw new Error('Cannot resolve HEAD. Make an initial commit first.');
  }
}

type BranchReader = (repo: { root: string; gitDir: string; head: string; branch: string }) => string | undefined;

function inspectRepository(cwd: string, readBranch?: BranchReader, readListing?: () => string | undefined) {
  // Do not inspect one checkout while accidentally writing to another index or ref store.
  if (['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE']
    .some(key => process.env[key] !== undefined)) {
    throw new Error('Custom Git repository or index environment is not supported.');
  }
  const { root, gitDir, head, branch: resolvedBranch } = identity(cwd);
  // core.worktree can point into a different repository, even a clone at
  // the very same commit. Do not mix its index with the caller's storage.
  if (root !== resolve(cwd) && privateDir(root) !== gitDir) {
    throw new Error('Working tree and starting directory use different Git directories.');
  }
  let branch: string;
  try {
    branch = resolvedBranch ?? git(root, ['symbolic-ref', '--quiet', 'HEAD']).replace(/\n$/, '');
  } catch {
    throw new Error('Detached HEAD is not supported. Switch to a branch.');
  }
  // An unborn HEAD can resolve to a tag named HEAD. Require the exact branch.
  const mismatch = 'Cannot match branch and HEAD. Check the current branch and its first commit.';
  if (!branch.startsWith('refs/heads/')) throw new Error(mismatch);
  if (!readBranch) {
    try {
      if (git(root, ['show-ref', '--verify', '--hash', branch], true).trim() !== head) throw new Error();
    } catch {
      throw new Error(mismatch);
    }
  }
  if (['MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'index.lock']
    .some(name => existsSync(join(gitDir, name)))) {
    throw new Error('Git operation in progress. Finish it first.');
  }
  if (git(root, ['config', '--type=bool', '--default=false', 'core.sparseCheckout']).trim() === 'true') {
    throw new Error('Sparse checkout is not supported.');
  }
  const listing = readListing?.() ?? git(root, ['ls-files', '--stage', '-v', '-z']);
  for (const entry of listing.split('\0')) {
    if (!entry) continue;
    if (entry.startsWith('M ')) throw new Error('Unresolved merge conflict.');
    if (!entry.startsWith('H ')) throw new Error('Unsupported index flags or conflicts.');
    if (entry.startsWith('H 160000 ')) throw new Error('Submodules are not supported.');
  }
  const repo = { root, gitDir, head, branch };
  // Keep the checkpoint inventory after the initial staged scan.
  if (readBranch && readBranch(repo) !== head) throw new Error(mismatch);
  return { repo, listing };
}

export function repository(cwd: string) {
  return inspectRepository(cwd).repo;
}

export function repositoryWithIndex(cwd: string, readBranch?: BranchReader) {
  return digestIndex(inspectRepository(cwd, readBranch));
}

function digestIndex({ repo, listing }: ReturnType<typeof inspectRepository>) {
  // Compare staged entries, ignoring index cache and on-disk format rewrites.
  return { ...repo, indexDigest: createHash('sha256').update(listing).digest('hex') };
}

function indexStamp(dir: string) {
  try {
    // A split index also depends on files outside the main index.
    if (readdirSync(dir).some(name => name.startsWith('sharedindex.'))) return undefined;
    const s = lstatSync(join(dir, 'index'), { bigint: true, throwIfNoEntry: false });
    return s?.isFile() && s.ino ? [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/') : undefined;
  } catch {
    return undefined; // Without a stamp we repeat the full Git index read.
  }
}

export function finishComparison(root: string, gitDir: string) {
  // ls-files may open the index before walking untracked files. Reuse its
  // staged entries only if the file stayed stable through the final checks.
  const stamp = indexStamp(gitDir);
  let combined: string;
  try {
    combined = git(root, ['ls-files', '--stage', '-v', '--others', '--exclude-standard', '-z'], true);
  } catch (error) {
    if (!(error instanceof Error && error.message === 'Git output exceeds 64 MiB.')) throw error;
    return { paths: untracked(root), current: repositoryWithIndex(root) };
  }
  const paths: string[] = [];
  const staged: string[] = [];
  for (const entry of combined.split('\0')) {
    if (entry.startsWith('? ')) {
      if (entry.length === 2) throw new Error('Incomplete Git path listing.');
      paths.push(entry.slice(2));
    } else if (entry) staged.push(entry);
  }
  const result = inspectRepository(root, undefined, () =>
    stamp && stamp === indexStamp(gitDir) ? (staged.length ? staged.join('\0') + '\0' : '') : undefined);
  return { paths, current: digestIndex(result) };
}

export function untracked(cwd: string): string[] {
  // Git may skip unreadable directories with a warning and still exit zero.
  return git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'], true).split('\0').filter(Boolean);
}
