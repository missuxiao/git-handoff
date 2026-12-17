import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Call Git without a shell. Preserve whitespace, including NUL-terminated paths. */
export function git(cwd: string, args: string[]): string {
  let output: Buffer;
  try {
    const argv = ['--no-pager', '--no-replace-objects', '-c', 'color.ui=false', ...args];
    const options = {
      cwd,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
      stdio: 'pipe' as const,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    };
    if (args[0] === 'for-each-ref') {
      // Git can skip broken refs with a warning and still exit successfully.
      const env = Object.fromEntries(Object.entries(options.env).filter(([key]) => !/^GIT_TRACE/i.test(key)));
      const result = spawnSync('git', argv, { ...options, env });
      if (result.error) throw result.error;
      if (result.status !== 0 || result.stderr.length) throw new Error('Incomplete reference inventory.');
      output = result.stdout;
    } else {
      output = execFileSync('git', argv, options);
    }
  } catch (error) {
    // stderr can contain paths or even contents. Do not expose it in the CLI.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new Error('Git or working directory not found.');
    if (code === 'ENOBUFS') throw new Error('Git output exceeds 64 MiB.');
    if (args[0] === 'stash') throw new Error('Git snapshot failed. Check Git identity and index state.');
    throw new Error(`Git ${args[0]} failed.`);
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(output);
}

export function repository(cwd: string) {
  // Do not inspect one checkout while accidentally writing to another index or ref store.
  if (['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE']
    .some(key => process.env[key] !== undefined)) {
    throw new Error('Custom Git repository or index environment is not supported.');
  }
  let root: string;
  try {
    root = resolve(git(cwd, ['rev-parse', '--show-toplevel']).replace(/\n$/, ''));
  } catch {
    throw new Error('Cannot open Git working tree. Check Git installation and repository.');
  }
  const gitDir = resolve(git(root, ['rev-parse', '--absolute-git-dir']).replace(/\n$/, ''));
  let head: string;
  let branch: string;
  try {
    head = git(root, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  } catch {
    throw new Error('Cannot resolve HEAD. Make an initial commit first.');
  }
  try {
    branch = git(root, ['symbolic-ref', '--quiet', 'HEAD']).trim();
  } catch {
    throw new Error('Detached HEAD is not supported. Switch to a branch.');
  }
  if (['MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'index.lock']
    .some(name => existsSync(join(gitDir, name)))) {
    throw new Error('Git operation in progress. Finish it first.');
  }
  if (git(root, ['config', '--type=bool', '--default=false', 'core.sparseCheckout']).trim() === 'true') {
    throw new Error('Sparse checkout is not supported.');
  }
  for (const entry of git(root, ['ls-files', '--stage', '-v', '-z']).split('\0')) {
    if (!entry) continue;
    if (entry.startsWith('M ')) throw new Error('Unresolved merge conflict.');
    if (!entry.startsWith('H ')) throw new Error('Unsupported index flags or conflicts.');
    if (entry.startsWith('H 160000 ')) throw new Error('Submodules are not supported.');
  }
  return { root, gitDir, head, branch };
}

export function untracked(cwd: string): string[] {
  return git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
}
