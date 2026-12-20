# 参与 Git Handoff · Contributing

中文和英文都欢迎。一个可复现的小例子、一处文档纠错，或一项改进都很有帮助。

English and Chinese are both welcome. A small reproduction or a documentation fix is a great first contribution.

## 报告问题 · Reporting a problem

请在临时仓库用虚构文件复现，写清保存时哪些改动已暂存、哪些还在工作区，以及预期和实际结果。不要贴原始日志、完整 JSON、密钥或私人路径。

Reproduce with dummy files in a disposable repository. Describe what was staged or unstaged at save time, then compare expected and actual results. Leave out raw logs, full JSON, secrets and personal paths.

## 本地开发 · Local development

需要 Git、Node.js 22+ 和 npm。在源码根目录运行：

Use Git, Node.js 22+ and npm. Run from the source checkout:

```sh
npm run setup:local
npm ci
npm run typecheck
npm test
npm run test:pack
```

首步可选，源码 ZIP 会跳过这一步，只在本仓库的 Git 排除文件里追加构建产物规则。`npm test` 会先编译；最后一步在临时目录离线安装并验证本地包。

The optional first step skips source archives and excludes generated files locally in this repository. `npm test` builds before testing. The last step installs and checks the local package offline in a temporary directory.

## 提交改动 · Opening a pull request

- 一次解决一个问题，说明影响和未验证的部分。Keep each change focused. Describe its impact and anything not tested.
- 修错先补回归测试。涉及 Git 写入时，只操作测试自己创建的临时仓库。For fixes, add a regression test first. Confine Git writes in tests to disposable repositories created by those tests.
- 命令行为改变时，同步更新帮助和[英文](README.md)、[中文](docs/zh-CN.md)、[日文](docs/ja.md)说明。For CLI changes, update the help text and all three language versions of the README.

## 维护边界 · Maintenance boundaries

- Git 进程统一由 `src/core/git.ts` 启动。保持工作目录显式、无 shell、隐藏子窗口。路径输出要验证分隔符，扫描不完整时停止。
- `checkpoint.ts` 的扫描负责核对每条记录与引用。查询单点时只保留编号和选中的记录，全量路径仅在需要时保留。不得因提前找到目标就跳过后面的坏记录。
- `diff.ts` 的 `compare` 统一计算暂存、工作区和未跟踪路径变化。`check.ts` 只判定规则。静默和只列路径时跳过不展示的历史重叠查询，错误仍走标准错误流。
- 快照和回执共用文件名冲突规则。新增读写流程时，用临时仓库复现失败，并核对 HEAD、暂存区、工作文件、已有 stash 和未跟踪内容。
- 资源对照请固定 Git 和 Node 版本、文件数、历史条数与每条路径数。区分 Node 峰值内存、Git 子进程和总耗时。测试静默命令时同时断言退出码、标准输出和标准错误。

Keep Git execution in `core/git.ts`, checkpoint validation in the shared scan, and change detection in `core/diff.ts`. Validate the full inventory even for a single ID. Keep output and exit codes in the CLI. Use the same filename collision rules for snapshots and recovery receipts. Measure memory and time separately on matched workloads.
