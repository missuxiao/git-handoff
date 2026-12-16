# Git Handoff

简体中文 · [English](README.en.md) · [设计与边界](docs/plan.md)

**交给 AI 之前存个点，回来只看这段时间动了哪些文件。** 不用先提交半成品，也不必清空个人 stash（Git 临时存档）。

你把一个文件暂存后又改了几行。AI 接手后重写了它。普通的提交对比会混入你之前的修改。Git Handoff 分别记住暂存区和工作文件，告诉你交接后哪一层变了。它不判断是谁改的，也不自动撤销。

![保存检查点，交给 AI 编辑，分别对比暂存区和工作区，测试后再决定是否合并](docs/flow-zh.png)

## 一次交接，两条命令

```sh
handoff save "改按钮前"
# 让 AI 编辑，先不要切分支或提交
handoff diff
```

`handoff`、`git handoff` 和 `git-handoff` 指向同一个程序。无需配置 Git 别名。只想看最近一次交接，不用记任何编号。

| 命令 | 用途 |
| --- | --- |
| `handoff save [标签]` | 保存当前两层状态，返回短编号 |
| `handoff list` | 按时间倒序显示编号、分支和标签 |
| `handoff diff [编号]` | 对比当前工作树、分支和提交匹配的最新检查点，或指定编号 |
| `handoff doctor` | 只读检查仓库、保存锁和检查点记录；不删锁、不自动修复 |

短编号通常是 4 位，例如 `handoff diff a7c2`。重号时 `list` 会显示更长的编号；旧短号不再唯一时会报错，不会猜。脚本建议使用 `--json` 中的完整 `id`。所有命令都支持 `--json`；输出可能包含本机路径、标签和文件名。成功返回 0（有差异也算成功），错误返回 2。

## 本地试用 · Alpha

尚未发布到 npm。需要 Node.js 22+、npm 和 Git。在源码根目录用 PowerShell 执行以下命令，入口只在当前窗口生效，不修改全局配置：

```powershell
npm run setup:local  # 可选：仅源码贡献者使用，排除本地构建产物
npm ci
npm run build
$tool = (Resolve-Path ./dist/bin/cli.js).Path
function handoff { node $tool @args }
handoff --help
```

然后切换到一个**已有提交、使用普通分支**的可信测试仓库，执行上面的两条交接命令。通过本地安装包安装后，可直接使用三个入口，无需定义函数。

### 如何读懂结果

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

开发验证：`npm run typecheck`、`npm test`、`npm run test:pack`。`setup:local` 只在源码仓库的 Git 本地排除文件中追加依赖、编译产物、覆盖率报告和打包文件的规则，不会改全局设置。测试在独立临时仓库运行。无第三方运行时依赖。

[MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
