# agentrail

[简体中文](README.md) · English · [Design notes (Chinese)](docs/plan.md)

**Remember where you left off before an AI coding agent takes over.**

Suppose you staged a change, kept editing the same file, then let an agent rewrite it. Restoring the last commit would lose both versions of your work. The goal is to show what changed since handoff and recover the staged and working copies separately.

![Proposed workflow: checkpoint, run one agent, inspect the diff, keep or preview a restore](docs/flow-en.png)

## Phase 0: Git experiments only

There is no installable CLI yet. The unscoped npm package `agentrail` is unrelated. Run the experiments from this checkout with Node.js 22+ and Git. No dependencies are required.

```sh
npm test
```

The tests create disposable repositories and verify file contents, the staging area, HEAD and an existing stash. They never restore files in your checkout. Untracked and ignored files are **not** captured. Local checkpoints are not offsite backups, and a diff cannot tell who made an edit.

Next: `save`, `list` and `diff` without setup, then `check`. Restore previews will precede any write-enabled rollback. Minimal reproductions are welcome; leave out secrets and private code.

[MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
