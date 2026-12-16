# Git Handoff

[简体中文](README.md) · English · [Design notes (Chinese)](docs/plan.md)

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

`diff [id]` defaults to the newest checkpoint matching this worktree, branch and HEAD. Use a short ID from `list` (usually four hex digits) or the full 24-digit `id` from `list --json`. Ambiguous IDs fail; run `list` again for longer IDs. All commands accept `--json` (includes local paths and labels). Exit 0 includes detected changes; errors return 2. A rename appears as deletion plus addition. The same path may appear in both comparisons.

Untracked files are recorded by name only. Edits to an existing untracked file are invisible. Ignored untracked files are excluded. Tracked content can remain in Git objects under `refs/git-handoff/`; avoid mirror pushes. Local checkpoints are not offsite backups. No restore, policy checks or automatic cleanup yet.

Use one task per worktree and separate branches for concurrent tasks. Pause edits during save and diff. Sparse checkouts, submodules, detached HEAD and conflicts are unsupported. Moving the checkout or damaging metadata may prevent access.

Run `npm run typecheck`, `npm test` and `npm run test:pack` for development. `setup:local` only appends build exclusions to this source repository’s Git info/exclude. Tests use disposable repositories. No third-party runtime dependencies.

[MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
