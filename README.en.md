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

### Review before committing

`handoff check [id]` requests review for more than 20 distinct changed paths or changes to root `.github/workflows/`, any `.env` or `.env.*` except `.env.example`, or any `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock` or `pnpm-lock.yaml`. Staged, working and untracked name changes count once per path; renames count both names. It never blocks commits. Existing untracked `.env` content edits and ignored untracked files are invisible.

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

From the source checkout after `npm ci`, run `npm run demo` to try the CLI in a disposable repository. It verifies that an unexpected workflow triggers exit 1 and then exits successfully.

`diff [id]` defaults to the newest checkpoint matching this worktree, branch and HEAD. Use a short ID from `list` (usually four hex digits) or the full 24-digit `id` from `list --json`. Ambiguous IDs fail; run `list` again for longer IDs. All commands accept `--json` (includes local paths and labels). Exit 0 includes detected diffs; `check` returns 1 for review, and errors return 2. A rename appears as deletion plus addition. The same path may appear in both comparisons.

Untracked files are recorded by name only. Edits to an existing untracked file are invisible. Ignored untracked files are excluded. Tracked content can remain in Git objects under `refs/git-handoff/`; avoid mirror pushes. Local checkpoints are not offsite backups. No restore, custom rules or automatic cleanup yet.

Use one task per worktree and separate branches for concurrent tasks. Pause edits during save and diff. Sparse checkouts, submodules, detached HEAD and conflicts are unsupported. Moving the checkout or damaging metadata may prevent access.

Run `npm run typecheck`, `npm test` and `npm run test:pack` for development. `setup:local` only appends build exclusions to this source repository’s Git info/exclude. Tests use disposable repositories. No third-party runtime dependencies.

[MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
