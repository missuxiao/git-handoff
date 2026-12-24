<p align="center"><strong>English</strong> &nbsp;·&nbsp; <a href="docs/zh-CN.md">简体中文</a> &nbsp;·&nbsp; <a href="docs/ja.md">日本語</a></p>

<p align="center"><img src="docs/handoff.svg" width="84" height="84" alt=""></p>

<h1 align="center">Git Handoff</h1>

<p align="center">See what changed after you handed unfinished work to a coding agent.</p>

<p align="center"><a href="https://github.com/missuxiao/git-handoff/releases/tag/v0.2.0-beta.1">Beta 1</a> &nbsp;·&nbsp; Node.js 22+ &nbsp;·&nbsp; Git &nbsp;·&nbsp; <a href="LICENSE">MIT</a></p>

**[Install package (.tgz)](https://github.com/missuxiao/git-handoff/releases/download/v0.2.0-beta.1/git-handoff-0.2.0-beta.1.tgz)** · [Demo source (.zip)](https://github.com/missuxiao/git-handoff/releases/download/v0.2.0-beta.1/git-handoff-source-0.2.0-beta.1.zip) · [Checksums](https://github.com/missuxiao/git-handoff/releases/download/v0.2.0-beta.1/SHA256SUMS.txt) · [Feedback](https://github.com/missuxiao/git-handoff/issues/new)

```sh
npm install -g git-handoff
```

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

## Install or upgrade with npm

Install Beta 1 from [npm](https://www.npmjs.com/package/git-handoff) with Git and Node.js 22+ available.

```sh
npm install -g git-handoff
handoff --version
handoff welcome --lang en
```

For offline installation, verify the downloaded package against the checksums above, then run `npm install -g --offline --ignore-scripts ./git-handoff-0.2.0-beta.1.tgz`.

Saving stops if the checkout points to a different Git directory or HEAD does not match the current branch. Pause edits during verification: `verify` and `audit` recheck file metadata before reporting success, but cannot lock out concurrent writers.

> **Only untracked filenames are recorded. Their contents cannot be recovered.**

## Try the demo

Unzip the [demo source](https://github.com/missuxiao/git-handoff/releases/download/v0.2.0-beta.1/git-handoff-source-0.2.0-beta.1.zip) and open the folder containing `package.json`. The demo uses a temporary repository. If you cloned the repo, run `npm run setup:local` first to keep build output out of `git status`.

```sh
npm ci
npm run demo
```

[Tell us about a real edit](https://github.com/missuxiao/git-handoff/issues/new). What did you expect, what did the report show, and did it change your decision? Include your OS and version. Leave out private paths, code and raw reports.

The demo runs the example in a temporary Git repository. It expects `check` to exit with `1` for the workflow. The demo itself exits with `0` if everything works.

![Example check report with one warning for the workflow and an informational note for the button.](docs/check-en.png)

A `!` means the path needs review. An `i` marks an earlier edit and won’t fail the check on its own.

From this version’s source tree after `npm ci`, run **`npm run demo:rescue`**. It backs up two checkpoints, moves the temporary project away, hides Git from the demo and retrieves the earlier working and staged versions. Only the demo’s temporary files are auto-confirmed.

<p align="center"><img src="docs/keeper-6c7db317b89f1a5a.svg" width="56" height="56" alt=""><br><em>Keeper, the night watch cat. “You create. I’ll keep watch.”</em></p>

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

**New in alpha.2:** `handoff list --current --search "UI" --limit 5` returns the five newest matches. `--current` selects checkpoints matching the current worktree, branch and HEAD. `--search <literal>` looks for a case-sensitive substring in the label, not a regular expression. Filters run before `--limit N`. You can use these options separately or together, but `list --vault` rejects all three.

If a save stopped before you saw confirmation, wait for other saves to finish, then run `handoff doctor` and `handoff list` before retrying. A lock alone doesn't mean a save is stuck. A complete checkpoint may exist even if nothing was printed.

In `doctor --json`, the `checkpoints` check counts valid pairs, metadata without a Git ref, refs without metadata, invalid metadata and mismatched pairs. Counts are provisional during saves. A changing or unreadable inventory returns an error instead of a misleading zero. No automatic repair is performed.

`save` prints a ready-to-copy command such as `handoff diff a7c2`. In `handoff list`, `*` marks the default and `-` indicates a branch or HEAD mismatch. Short IDs abbreviate the random part, not the start of the full ID.

### Review before committing

**New in alpha.3** Run `handoff diff --stat` for counts without paths or labels, or `handoff diff --name-only` for distinct paths. Choose one.

`handoff check --max-files 5 --quiet` changes the path limit from 20 to 5 for this run only. Scope and protected paths still count. Exit 0 (pass) and 1 (review) print nothing. Exit 2 means the check failed and writes a diagnostic to stderr. To see why a review was requested, repeat the command without `--quiet`. Do not combine `--quiet` with `--json`.

Run `handoff coverage --vault "$HOME/handoff-vault"` to verify both layers of each saved checkpoint. Without a vault, backups are unchecked. Exit 1 indicates missing backups, no checkpoints or current untracked files. Failures return 2. Pause writes. Later edits are excluded.

**Check a file across backups.** Pause writers. `handoff history --file button.txt --vault "$HOME/handoff-vault" --verify` reads the manifests and verifies only that path in both layers, without Git. Missing files are distinct from unreadable manifests. Failures return 2 with partial results. Exit 0 can mean no match. Verify your saved digest before recovery.

**Offline backup health.** Pause writers. Run `handoff doctor --vault "$HOME/handoff-vault" --file button.txt` without Git. It checks both layers of every backup. The optional exact path highlights verified, failed or absent files. Unreadable manifests remain unknown. Damage, an empty vault, unknown files or unreferenced objects return 2. A clean result returns 0 and reports logical bytes and vault file sizes. Nothing is repaired or deleted. Keep independent digests to detect missing or replaced history.

Saving requires hard links in the Git metadata directory. A stopped save can leave a lock or pending file. Stop other writers and run `handoff doctor` before taking action. A crash between metadata and reference publication can still leave an incomplete pair. If a single complete record is still linked to its pending file under a save lock and lacks its ref, you can still run `diff` or `check` with the full 24-digit ID of an earlier valid checkpoint. Listing and saving stay blocked.

Save requests disk flushes for new Git objects and references, without changing your settings. On Linux it also syncs the publication directories. If a final sync fails, run `handoff doctor` and `handoff list` before retrying. The checkpoint may already exist. This does not guarantee survival of a power loss.

On local filesystems that support OS locks, save uses a short-lived worker with built-in SQLite when available on Node 22.13+ (23.4+ for Node 23). The empty `save.guard` file stays in place. The next save can reclaim an interrupted read phase only with matching ownership evidence and a valid inventory. Older runtimes or builds without SQLite use exclusive file creation. If blocked, stop writers, preserve the files and run `handoff doctor`. Never delete a lock based on its age or PID alone.

> The published `0.2.0-alpha.11` package shows no save progress. Its `handoff doctor` command does not check `save.guard`. A nonempty guard still blocks `handoff save`.

In Beta 1, an invalid `save.guard` or a `save.guard-*` file that blocks saving makes `handoff doctor` exit with code 2. Scripts may previously have seen 0 for the same files. The check leaves the files in place. A healthy report does not guarantee the next save will succeed.

In interactive terminals, saves lasting over a second show the current step and elapsed time. The bar counts completed steps. Narrow terminals, pipes, CI and `--json` stay quiet.

Pressing Ctrl-C in the interactive guide exits with code 130.

Pause edits and staging during checks. If Git warns while scanning untracked files or an index change is detected during comparison, `check` exits with 2. Resolve the warning or wait for writes to finish before retrying. Checkpoint records with invalid UTF-8 are rejected. `audit` rejects sibling names that collide after normalization.

`handoff check [id]` requests review for out-of-scope changes, more than 20 distinct changed paths or changes to root `.github/workflows/`, any `.env` or `.env.*` except `.env.example`, or any `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock` or `pnpm-lock.yaml`. Staged, working and untracked name changes count once per path; renames count both names. It never blocks commits. Existing untracked `.env` content edits and ignored untracked files are invisible.

### Preview only

`handoff rollback [id] --dry-run` shows staged and working changes separately. In `--json` output, `remove` refers only to an index entry, never deletion of a working file. Occupied paths and staged additions without an identical working copy require manual review (`blocked`). No files are restored. A successful report can include blocked actions. Without `--dry-run` the command refuses to run.

## Use it in your own checkout

To run from source, after `npm ci`, run these commands in Bash or Zsh from the source directory. The function lasts for this shell session.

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

Run `handoff --version` to check the installed build. Use `--lang zh` or `--lang en` for one command.

CLI messages, reports and the demo use Chinese for Chinese locales and English otherwise. Paths, labels, commands and `--json` output are unchanged. In the guide, press `L` to switch languages for this session. Examples are never executed; only `2` inspects the current directory.

The HANDOFF banner appears when the guide starts, not during installation. It adapts to narrow panes and respects `NO_COLOR`. In CI, pipelines or terminals under 26 columns, `welcome` prints instructions without waiting for input.

To try a locally built tarball without a global install, run this from its directory (substitute the actual filename):

```sh
npx --offline --yes --ignore-scripts --package="$PWD/git-handoff-0.2.0-beta.1.tgz" -- handoff welcome
```

`diff [id]` defaults to the newest checkpoint matching this worktree, branch and HEAD. Use a short ID from `list` (usually four hex digits) or the full 24-digit `id` from `list --json`. Ambiguous IDs fail; run `list` again for longer IDs. All commands accept `--json` (includes local paths and labels). Exit 0 includes detected diffs; `check` returns 1 for review, and errors return 2. A rename appears as deletion plus addition. The same path may appear in both comparisons.

Untracked files are recorded by name only. Edits to an existing untracked file are invisible. Ignored untracked files are excluded. Tracked content can remain in Git objects under `refs/git-handoff/`; avoid mirror pushes. Local checkpoints are not offsite backups. No in-place rollback, custom rules or automatic cleanup yet.

Use one task per worktree and separate branches for concurrent tasks. Pause edits during save and diff. Sparse checkouts, submodules, detached HEAD and conflicts are unsupported. Moving the checkout or damaging metadata may prevent access.

## Back up and recover files

**`save` is not an independent backup.** Before you lose access to the project, run `backup` for each checkpoint you need. It saves both layers, including paths outside `--scope`, and reuses identical content. To survive disk loss, keep the entire vault, including hidden files, on a separate drive.

**Backups aren’t encrypted.** Use absolute paths outside Git, with trusted, stable parent directories that already exist. Writing requires hard links. Start with a new or empty vault; reuse it for later backups.

In the original worktree, look up the exact repo-relative path, using the old name if renamed. Replace `ID` with your chosen checkpoint. Even after a commit or branch change you can inspect, back up and export old IDs. `diff` and `check` still require a matching branch and HEAD.

```sh
handoff history --file button.txt
handoff files ID --layer working
handoff backup ID --vault "$HOME/handoff-vault"
```

**`backup` and `recover` preview first.** Check the ID, selection and paths. Repeat the same command with `--confirm TOKEN` using that preview’s code. If anything changes, preview again. Keep the **manifest SHA-256** from `backup` separately for `MANIFEST_SHA`.

### If the project or Git is gone

Use Node.js and this build’s `handoff` with the vault’s current path. Get the ID from `list --vault`. Listing doesn’t check file contents; `verify` checks both layers. This example retrieves the staged “Save”, not the working “Save draft”.

```sh
handoff list --vault "$HOME/handoff-vault"
handoff verify ID --vault "$HOME/handoff-vault" --expect MANIFEST_SHA
handoff recover ID --vault "$HOME/handoff-vault" --expect MANIFEST_SHA --layer staged --file button.txt --out "$HOME/button-copy.txt"
```

Confirm the preview. `recover` checks the source, reads back the copy and writes `button-copy.txt.handoff.json` beside it. Save the **receipt SHA-256** (`receiptSha256`) separately for `RECEIPT_SHA`. `audit` takes the copy’s path and needs neither Git nor the vault.

```sh
handoff audit --out "$HOME/button-copy.txt" --expect RECEIPT_SHA
```

For a whole layer, use `--tree` instead of `--file` and a new directory for `--out`. If the original worktree is intact, omit `--vault` and `--expect` to export directly:

```sh
handoff recover ID --layer working --tree --out "$HOME/working-copy"
```

- **Which digest?** `history` and `files` also accept `--vault`. With a vault, `verify`, `files` and `recover` take the manifest digest in `--expect`. `audit` takes the receipt digest, not the copy’s `sha256`. Manifests and receipts are unsigned. Without a trusted digest, a match doesn’t prove origin. Keep JSON output private.
- **New copies only.** The output and receipt must both be new and outside the vault. No in-place rollback. Don’t let other processes swap directories during export.
- **Regular tracked files only.** Copies contain raw Git data, not history, untracked drafts, symlinks, permissions, checkout conversions or LFS payloads. Single-file previews show the Git object ID in `--json`. Nonportable or conflicting paths can stop the operation. Limits: 32 MiB per file; 512 MiB, 20,000 files and 20,000 directories per layer.
- **After interruption:** don’t edit leftover `.pending-*` files; they may share data with a finished file. Check backups with `list --vault` and `verify`. If a tree has `.handoff-incomplete` or a copy lacks a valid receipt, retry at a new path. Verification can’t guarantee durability after power loss.

## Development

Run `npm run typecheck`, `npm test` and `npm run test:pack` for development. `npm run setup:local` skips source ZIPs and only appends build exclusions to this source repository’s Git info/exclude. Tests use disposable repositories. No third-party runtime dependencies.

[Contributing](CONTRIBUTING.md) · [Design notes (Chinese)](docs/plan.md) · [MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
