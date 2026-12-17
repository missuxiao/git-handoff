# Git Handoff

[简体中文](README.md) · English · [Design notes (Chinese)](docs/plan.md) · [Contributing](CONTRIBUTING.md)

**Hand unfinished code to an AI agent without a WIP commit or a stash.** `handoff save` marks the handoff. `handoff diff` shows which files differ from that point now.

**First time?** This alpha is not on npm. With Node.js 22+, npm and Git installed, unpack the source ZIP or clone the repository. In the directory containing `package.json`, run:

```sh
npm ci
npm run demo
```

For a Git clone, run `npm run setup:local` before `npm ci` to keep generated files out of the checkout’s change list. Skip this for ZIPs.

The demo edits a button and adds an unexpected workflow in a disposable repository. You don't need your own project. For real use, follow the local setup below and switch to a Git checkout with at least one commit:

```sh
handoff save "tune combat"
# Let the agent edit without committing or switching branches.
handoff diff
```

Run `handoff check` before committing. The example below is rendered from `npm run demo`. A path appears once with all reasons. `!` means review; `i` means the file already had unfinished work. An `i` alone does not fail the check. The text report uses your locale; `check --json` keeps its policy fields. For overlap data use `diff --json`.

![Review: one workflow is both protected and out of scope. The button file had unfinished edits.](docs/check-en.png)

## How does `save` know what I changed earlier?

Suppose attack power in `src/combat.ts` was 100 in the last commit. You raised it to 120 and handed off the combat system without committing. Now it's 150.

```mermaid
flowchart LR
    A["Last commit: 100"] -->|Uncommitted edit| B["Handoff at save: 120"]
    B -->|diff compares| C["Now: 150"]
```

`diff` puts `src/combat.ts` first because **it had uncommitted changes at handoff and changed again**. Below that, it compares the staging area and working files against their own saved versions. The report shows paths and statuses, not attack values.

Git Handoff compares these three states. It doesn't know the edit history, who made an edit or whether edits touched the same line. If only attack power changes and nothing is staged:

- Leave it at 120, or change it to 150 and back to 120: `diff` sees no change either way.
- Commit 120 **before** saving, then change it to 150: `diff` lists a regular change, not an overlap.
- Return to the last committed value of 100 after saving at 120: the file still comes first because 100 differs from 120.

`diff --json` lists each overlapping path once in `overlapPaths`. Overlap alone doesn't trigger a `check` warning.

## Set an optional task scope

```sh
handoff save "login" --scope src/login --scope test/login
# Review the login changes before committing.
handoff check
```

Repeat `--scope` for each file or directory. Use case-sensitive, repository-root-relative paths with forward slashes. A trailing slash is optional. Paths are literal, not globs: `src/login` includes `src/login/form.ts` but not `src/login-old/form.ts`. Brackets are literal: `--scope "app/users/[id]"`.

**Scope doesn't limit what gets saved or edited.** `diff` still reports all visible changes. If any changed path falls outside every scope, `check` lists it and exits with 1 for review. For scoped checkpoints, `save`, `list` and `check` include `scopes` in their JSON output. Only `check` adds `outOfScopePaths`.

This version reads older checkpoints. Checkpoints saved with `--scope` use a new format, so don't mix versions in the same worktree.

## Finding a checkpoint

The installed package provides `handoff`, `git handoff` and `git-handoff`. No Git alias required. `handoff list` shows the latest checkpoints first. `handoff doctor` checks repository support, the save lock and checkpoint records without removing locks or repairing anything.

`save` prints a ready-to-copy command such as `handoff diff a7c2`. In `handoff list`, `*` marks the default and `-` indicates a branch or HEAD mismatch. Short IDs abbreviate the random part, not the start of the full ID.

### Review before committing

`handoff check [id]` requests review for out-of-scope changes, more than 20 distinct changed paths or changes to root `.github/workflows/`, any `.env` or `.env.*` except `.env.example`, or any `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock` or `pnpm-lock.yaml`. Staged, working and untracked name changes count once per path; renames count both names. It never blocks commits. Existing untracked `.env` content edits and ignored untracked files are invisible.

### Preview only

`handoff rollback [id] --dry-run` shows staged and working changes separately. `remove` refers only to an index entry, never deletion of a working file. Occupied paths and staged additions without an identical working copy require manual review (`blocked`). No files are restored. A successful report can include blocked actions. Without `--dry-run` the command refuses to run.

## Local alpha · not published to npm

After `npm ci`, build from the source root and define the command for this shell:

```sh
npm run build
tool="$PWD/dist/bin/cli.js"
handoff() { node "$tool" "$@"; }
handoff --help
```

A source ZIP is not a Git checkout. Switch to a trusted Git repository on a branch with at least one commit before running:

```sh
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
npx --offline --yes --ignore-scripts --package="$PWD/git-handoff-0.1.0-alpha.9.tgz" -- handoff welcome
```

From the source checkout after `npm ci`, run `npm run demo` to try the CLI in a disposable repository. It verifies that an unexpected workflow triggers exit 1, previews the rollback scope, then exits successfully.

`diff [id]` defaults to the newest checkpoint matching this worktree, branch and HEAD. Use a short ID from `list` (usually four hex digits) or the full 24-digit `id` from `list --json`. Ambiguous IDs fail; run `list` again for longer IDs. All commands accept `--json` (includes local paths and labels). Exit 0 includes detected diffs; `check` returns 1 for review, and errors return 2. A rename appears as deletion plus addition. The same path may appear in both comparisons.

Untracked files are recorded by name only. Edits to an existing untracked file are invisible. Ignored untracked files are excluded. Tracked content can remain in Git objects under `refs/git-handoff/`; avoid mirror pushes. Local checkpoints are not offsite backups. No write-enabled restore, custom rules or automatic cleanup yet.

Use one task per worktree and separate branches for concurrent tasks. Pause edits during save and diff. Sparse checkouts, submodules, detached HEAD and conflicts are unsupported. Moving the checkout or damaging metadata may prevent access.

Run `npm run typecheck`, `npm test` and `npm run test:pack` for development. `npm run setup:local` skips source ZIPs and only appends build exclusions to this source repository’s Git info/exclude. Tests use disposable repositories. No third-party runtime dependencies.

[MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
