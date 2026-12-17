<p align="center"><strong>English</strong> &nbsp;·&nbsp; <a href="docs/zh-CN.md">简体中文</a> &nbsp;·&nbsp; <a href="docs/ja.md">日本語</a></p>

<p align="center"><img src="docs/handoff.svg" width="84" height="84" alt=""></p>

<h1 align="center">Git Handoff</h1>

<p align="center">See what changed after you handed unfinished work to a coding agent.</p>

<p align="center"><a href="https://github.com/missuxiao/git-handoff/releases">Alpha</a> &nbsp;·&nbsp; Node.js 22+ &nbsp;·&nbsp; Git &nbsp;·&nbsp; <a href="LICENSE">MIT</a></p>

![Save a checkpoint, compare the button edit, then review an unexpected GitHub Actions workflow.](docs/demo.gif)

You staged “Save” in `button.txt`, then typed “Save draft” without staging it. Now you want an agent to finish the button. You can leave both versions where they are.

```sh
handoff save before-edit --scope button.txt
# Stay on this branch.
# Let the agent edit without committing.
handoff diff
handoff check
```

![The staged text stays “Save”. The working file changes from “Save draft” to “Save changes”. A workflow appears outside the task scope.](docs/handoff-en.png)

The button changed. So why is there a new GitHub Actions workflow?

`diff` puts `button.txt` first because it had edits at handoff and changed again. `check` flags the workflow because it’s protected and outside the scope you set.

## Try the demo

Under **Assets** on the [releases page](https://github.com/missuxiao/git-handoff/releases), download `git-handoff-source-*.zip`. Unzip it and open the directory containing `package.json`. You’ll need Git, Node.js 22+ and npm. If you cloned the repo, run `npm run setup:local` first to keep build output out of `git status`.

```sh
npm ci
npm run demo
```

The demo runs the example in a temporary Git repository. It expects `check` to exit with `1` for the workflow. The demo itself exits with `0` if everything works.

![Example check report with one warning for the workflow and an informational note for the button.](docs/check-en.png)

A `!` means the path needs review. An `i` marks an earlier edit and won’t fail the check on its own.

## What does diff compare?

Git Handoff compares the staging area and working files separately against the checkpoint. In this example, “Save” stayed staged the whole time. If you put “Save draft” back in the working file, the button drops out of the report.

The diagram shows the file contents so you can follow the example. The CLI reports paths and statuses. It can’t tell who made an edit or whether two edits touched the same line. `handoff diff --json` lists paths changed both before and after the checkpoint in `overlapPaths`.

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

If a save stopped before you saw confirmation, wait for other saves to finish, then run `handoff doctor` and `handoff list` before retrying. A lock alone doesn't mean a save is stuck. A complete checkpoint may exist even if nothing was printed.

In `doctor --json`, the `checkpoints` check counts valid pairs, metadata without a Git ref, refs without metadata, invalid metadata and mismatched pairs. Counts are provisional during saves. A changing or unreadable inventory returns an error instead of a misleading zero. No automatic repair is performed.

`save` prints a ready-to-copy command such as `handoff diff a7c2`. In `handoff list`, `*` marks the default and `-` indicates a branch or HEAD mismatch. Short IDs abbreviate the random part, not the start of the full ID.

### Review before committing

`handoff check [id]` requests review for out-of-scope changes, more than 20 distinct changed paths or changes to root `.github/workflows/`, any `.env` or `.env.*` except `.env.example`, or any `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock` or `pnpm-lock.yaml`. Staged, working and untracked name changes count once per path; renames count both names. It never blocks commits. Existing untracked `.env` content edits and ignored untracked files are invisible.

### Preview only

`handoff rollback [id] --dry-run` shows staged and working changes separately. In `--json` output, `remove` refers only to an index entry, never deletion of a working file. Occupied paths and staged additions without an identical working copy require manual review (`blocked`). No files are restored. A successful report can include blocked actions. Without `--dry-run` the command refuses to run.

## Use it in your own checkout

This alpha isn’t on npm. After `npm ci`, run these commands in Bash or Zsh from the source directory. The function lasts for this shell session.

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

CLI messages, reports and the demo use Chinese for Chinese locales and English otherwise. Paths, labels, commands and `--json` output are unchanged. In the guide, press `L` to switch languages for this session. Examples are never executed; only `2` inspects the current directory.

The HANDOFF banner appears when the guide starts, not during installation. It adapts to narrow panes and respects `NO_COLOR`. In CI, pipelines or terminals under 26 columns, `welcome` prints instructions without waiting for input.

To try a downloaded tarball without a global install, run this from its directory (substitute the actual filename):

```sh
npx --offline --yes --ignore-scripts --package="$PWD/git-handoff-0.1.0-alpha.10.tgz" -- handoff welcome
```

`diff [id]` defaults to the newest checkpoint matching this worktree, branch and HEAD. Use a short ID from `list` (usually four hex digits) or the full 24-digit `id` from `list --json`. Ambiguous IDs fail; run `list` again for longer IDs. All commands accept `--json` (includes local paths and labels). Exit 0 includes detected diffs; `check` returns 1 for review, and errors return 2. A rename appears as deletion plus addition. The same path may appear in both comparisons.

Untracked files are recorded by name only. Edits to an existing untracked file are invisible. Ignored untracked files are excluded. Tracked content can remain in Git objects under `refs/git-handoff/`; avoid mirror pushes. Local checkpoints are not offsite backups. No write-enabled restore, custom rules or automatic cleanup yet.

Use one task per worktree and separate branches for concurrent tasks. Pause edits during save and diff. Sparse checkouts, submodules, detached HEAD and conflicts are unsupported. Moving the checkout or damaging metadata may prevent access.

Run `npm run typecheck`, `npm test` and `npm run test:pack` for development. `npm run setup:local` skips source ZIPs and only appends build exclusions to this source repository’s Git info/exclude. Tests use disposable repositories. No third-party runtime dependencies.

[Contributing](CONTRIBUTING.md) · [Design notes (Chinese)](docs/plan.md) · [MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
