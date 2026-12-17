# Git Handoff

[简体中文](README.md) · English · [Design notes (Chinese)](docs/plan.md) · [Contributing](CONTRIBUTING.md)

**See which files changed since you handed a task to an AI coding agent.** No WIP commit or personal stash entry required.

Stage a change, keep editing the same file, then hand it off. Git Handoff compares the index and working files against their own saved versions. It reports paths and statuses, not line patches, authorship or automatic undo.

![Save a checkpoint, run one task, compare both layers and test before merging](docs/flow-en.png)

## Two commands per task

```sh
handoff save "before refactor"
# Let the agent edit without committing or switching branches.
handoff diff
```

The installed package provides `handoff`, `git handoff` and `git-handoff`. No Git alias required. `handoff list` shows the latest checkpoints first. `handoff doctor` checks repository support, the save lock and checkpoint records without removing locks or repairing anything.

`save` prints a ready-to-copy command such as `handoff diff a7c2`. In `handoff list`, `*` marks the default and `-` indicates a branch or HEAD mismatch. Short IDs abbreviate the random part, not the start of the full ID.

### Review unfinished work first

If you had an uncommitted edit to `button.ts` and the same path changed again after handoff, `handoff diff` lists it first, above the separate staged and working changes. This is a path overlap, not proof of a line conflict or authorship. JSON exposes distinct paths in `overlapPaths`. This does not change `check` exit codes. Untracked files are still names only.

### Review before committing

`handoff check [id]` requests review for more than 20 distinct changed paths or changes to root `.github/workflows/`, any `.env` or `.env.*` except `.env.example`, or any `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock` or `pnpm-lock.yaml`. Staged, working and untracked name changes count once per path; renames count both names. It never blocks commits. Existing untracked `.env` content edits and ignored untracked files are invisible.

### Preview only

`handoff rollback [id] --dry-run` shows staged and working changes separately. `remove` refers only to an index entry, never deletion of a working file. Occupied paths and staged additions without an identical working copy require manual review (`blocked`). No files are restored. A successful report can include blocked actions. Without `--dry-run` the command refuses to run.

## Local alpha · not published to npm

Use Node.js 22+, npm and Git. Build from the source root, then try it in a trusted repository on a branch with at least one commit:

```sh
npm run setup:local  # optional: exclude build output in this source checkout
npm ci
npm run build
tool="$PWD/dist/bin/cli.js"
handoff() { node "$tool" "$@"; }
handoff --help
# Optionally cd into a test checkout now.
handoff save "before refactor"
# Edit files without committing or switching branches.
handoff list
handoff diff
```

From source, `npm run welcome` builds and opens the guide. After installation, run `handoff` in an interactive terminal or `handoff welcome`. Use ↑/↓ and Enter, or press `1` for examples, `2` for read-only diagnostics, `3` to understand the rollback preview, or `Q` to exit. From a detail page, jump directly to another number or press Enter or Esc for the menu. The banner appears only once.

The guide uses Chinese or English based on your locale. Press `L` to switch languages for this session. Examples are never executed; only `2` inspects the current directory.

The HANDOFF banner appears when the guide starts, not during installation. It adapts to narrow panes and respects `NO_COLOR`. In CI, pipelines or terminals under 26 columns, `welcome` prints instructions without waiting for input.

To try a downloaded tarball without a global install, run this from its directory (substitute the actual filename):

```sh
npx --offline --yes --ignore-scripts --package="$PWD/git-handoff-0.1.0-alpha.6.tgz" -- handoff welcome
```

From the source checkout after `npm ci`, run `npm run demo` to try the CLI in a disposable repository. It verifies that an unexpected workflow triggers exit 1, previews the rollback scope, then exits successfully.

`diff [id]` defaults to the newest checkpoint matching this worktree, branch and HEAD. Use a short ID from `list` (usually four hex digits) or the full 24-digit `id` from `list --json`. Ambiguous IDs fail; run `list` again for longer IDs. All commands accept `--json` (includes local paths and labels). Exit 0 includes detected diffs; `check` returns 1 for review, and errors return 2. A rename appears as deletion plus addition. The same path may appear in both comparisons.

Untracked files are recorded by name only. Edits to an existing untracked file are invisible. Ignored untracked files are excluded. Tracked content can remain in Git objects under `refs/git-handoff/`; avoid mirror pushes. Local checkpoints are not offsite backups. No write-enabled restore, custom rules or automatic cleanup yet.

Use one task per worktree and separate branches for concurrent tasks. Pause edits during save and diff. Sparse checkouts, submodules, detached HEAD and conflicts are unsupported. Moving the checkout or damaging metadata may prevent access.

Run `npm run typecheck`, `npm test` and `npm run test:pack` for development. `setup:local` only appends build exclusions to this source repository’s Git info/exclude. Tests use disposable repositories. No third-party runtime dependencies.

[MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
