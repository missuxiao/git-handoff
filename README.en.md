# Git Handoff

[English documentation](README.md) · [简体中文](docs/zh-CN.md) · [日本語](docs/ja.md)

Download `git-handoff-0.2.0-alpha.11.tgz` from the [GitHub prerelease](https://github.com/missuxiao/git-handoff/releases/tag/v0.2.0-alpha.11), then run `npm install -g --offline --ignore-scripts ./git-handoff-0.2.0-alpha.11.tgz` and check `handoff --version`.

The [list filters](README.md#finding-a-checkpoint) are new in `0.2.0-alpha.2` and are not in the npm build `0.2.0-alpha.1`. In `handoff list --current --search <literal> --limit N`, results are filtered by current worktree, branch, HEAD and case-sensitive label substring before the limit applies. `list --vault` rejects all three options.

Saving stops if the checkout points to a different Git directory or HEAD does not match the current branch. Pause edits during verification: `verify` and `audit` recheck file metadata before reporting success, but cannot lock out concurrent writers.

Untracked file contents cannot be recovered.

**New in alpha.3** Run `handoff diff --stat` for counts without paths or labels, or `handoff diff --name-only` for distinct paths. Choose one.

`handoff check --max-files 5 --quiet` changes the path limit from 20 to 5 for this run only. Scope and protected paths still count. Exit 0 (pass) and 1 (review) print nothing. Exit 2 means the check failed and writes a diagnostic to stderr. To see why a review was requested, repeat the command without `--quiet`. Do not combine `--quiet` with `--json`.

Run `handoff coverage --vault "$HOME/handoff-vault"` to verify both layers of each saved checkpoint. Without a vault, backups are unchecked. Exit 1 indicates missing backups, no checkpoints or current untracked files. Failures return 2. Pause writes. Later edits are excluded.

**Check a file across backups.** Pause writers. `handoff history --file button.txt --vault "$HOME/handoff-vault" --verify` reads the manifests and verifies only that path in both layers, without Git. Missing files are distinct from unreadable manifests. Failures return 2 with partial results. Exit 0 can mean no match. Verify your saved digest before recovery.

**Offline backup health.** Pause writers. Run `handoff doctor --vault "$HOME/handoff-vault" --file button.txt` without Git. It checks both layers of every backup. The optional exact path highlights verified, failed or absent files. Unreadable manifests remain unknown. Damage, an empty vault, unknown files or unreferenced objects return 2. A clean result returns 0 and reports logical bytes and vault file sizes. Nothing is repaired or deleted. Keep independent digests to detect missing or replaced history.

Saving requires hard links in the Git metadata directory. A stopped save can leave a lock or pending file. Stop other writers and run `handoff doctor` before taking action. A crash between metadata and reference publication can still leave an incomplete pair. If a single complete record is still linked to its pending file under a save lock and lacks its ref, you can still run `diff` or `check` with the full 24-digit ID of an earlier valid checkpoint. Listing and saving stay blocked.

Save requests disk flushes for new Git objects and references, without changing your settings. On Linux it also syncs the publication directories. If a final sync fails, run `handoff doctor` and `handoff list` before retrying. The checkpoint may already exist. This does not guarantee survival of a power loss.

On local filesystems that support OS locks, save uses a short-lived worker with built-in SQLite when available on Node 22.13+ (23.4+ for Node 23). The empty `save.guard` file stays in place. The next save can reclaim an interrupted read phase only with matching ownership evidence and a valid inventory. Older runtimes or builds without SQLite use exclusive file creation. If blocked, stop writers, preserve the files and run `handoff doctor`. Never delete a lock based on its age or PID alone.

> The published `0.2.0-alpha.11` package shows no save progress. Its `handoff doctor` command does not check `save.guard`. A nonempty guard still blocks `handoff save`. A build from `main` can show the same version. Check the installation source before relying on these features.

With a `main` build, an invalid `save.guard` or a `save.guard-*` file that blocks saving makes `handoff doctor` exit with code 2. Scripts may previously have seen 0 for the same files. The check leaves the files in place. A healthy report does not guarantee the next save will succeed.

In interactive terminals, saves lasting over a second show the current step and elapsed time. The bar counts completed steps. Narrow terminals, pipes, CI and `--json` stay quiet.

Pressing Ctrl-C in the interactive guide exits with code 130.

Pause edits and staging during checks. If Git warns while scanning untracked files or an index change is detected during comparison, `check` exits with 2. Resolve the warning or wait for writes to finish before retrying. Checkpoint records with invalid UTF-8 are rejected. `audit` rejects sibling names that collide after normalization.
