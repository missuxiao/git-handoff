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
