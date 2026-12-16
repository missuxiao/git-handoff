# Git Handoff

简体中文 · [English](README.en.md) · [设计与边界](docs/plan.md)

**交给 AI 之前存个点，回来只看这段时间动了哪些文件。** 不用先提交半成品，也不必清空个人 stash（Git 临时存档）。

你把一个文件暂存后又改了几行。AI 接手后重写了它。普通的提交对比会混入你之前的修改。Git Handoff 分别记住暂存区和工作文件，告诉你交接后哪一层变了。它不判断是谁改的，也不自动撤销。

![保存检查点，交给 AI 编辑，分别对比暂存区和工作区，测试后再决定是否合并](docs/flow-zh.png)

## 本地试用 · Alpha

尚未发布到 npm。需要 Node.js 22+、npm 和 Git。在源码根目录构建：

```sh
npm ci
npm run build
node dist/bin/cli.js --help
```

以下用 PowerShell 记住入口，再进入一个**已有提交、使用普通分支**的测试仓库。不要在两次对比之间切分支或提交。

```powershell
$tool = (Resolve-Path ./dist/bin/cli.js).Path
# 现在可用 Set-Location 切到测试仓库
node $tool save "改按钮前"
# 编辑文件，暂时不要提交
node $tool list
node $tool diff
```

`diff` 默认选择当前工作目录、分支和提交匹配的最新检查点。可追加 `list` 中的完整编号。三个命令都支持 `--json`；输出包含本机路径、标签和文件名，分享前请检查。成功返回 0（包括有差异），错误返回 2。

```text
暂存区 / Staged: 0
工作区 / Working: 1
  M "src/button.ts"
  + 未跟踪 / Untracked: "notes.txt"
```

`M` 修改、`A` 新增、`D` 删除。重命名按旧路径删除、新路径新增显示。这是**文件状态摘要**，不显示逐行补丁。两个区域都与各自的保存版本比较，同一文件可能出现两次。

## 使用边界

- 未跟踪文件只记录路径，不存内容；同名文件的内容变化不可见。忽略的未跟踪文件不扫描。已跟踪内容可能留在本机 Git 对象库，检查点不是异地备份。
- 一个工作目录一次一个任务。并行请分开分支和工作目录（`git worktree`），不要边保存边编辑。暂不支持子模块、稀疏检出、分离 HEAD 或合并冲突等状态。
- 尚无恢复、规则扫描或自动清理。目录迁移或记录损坏时会停止；存储与清理见[开发说明](docs/plan.md)。

开发验证：`npm run typecheck`、`npm test`。测试在独立临时仓库运行。无第三方运行时依赖。

[MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
