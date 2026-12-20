# Git Handoff

[English documentation](README.md) · [简体中文](docs/zh-CN.md) · [日本語](docs/ja.md)

Download `git-handoff-0.2.0-alpha.2.tgz` from the [GitHub prerelease](https://github.com/missuxiao/git-handoff/releases/tag/v0.2.0-alpha.2), then run `npm install -g --offline --ignore-scripts ./git-handoff-0.2.0-alpha.2.tgz` and check `handoff --version`.

The [list filters](README.md#finding-a-checkpoint) are new in `0.2.0-alpha.2` and are not in the npm build `0.2.0-alpha.1`. In `handoff list --current --search <literal> --limit N`, results are filtered by current worktree, branch, HEAD and case-sensitive label substring before the limit applies. `list --vault` rejects all three options.

Saving stops if the checkout points to a different Git directory or HEAD does not match the current branch. Pause edits during verification: `verify` and `audit` recheck file metadata before reporting success, but cannot lock out concurrent writers.

Pause edits and staging during checks. If Git warns while scanning untracked files or an index change is detected during comparison, `check` exits with 2. Resolve the warning or wait for writes to finish before retrying. Checkpoint records with invalid UTF-8 are rejected. `audit` rejects sibling names that collide after normalization.

Untracked file contents cannot be recovered.
