<p align="center"><a href="../README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong> &nbsp;·&nbsp; <a href="ja.md">日本語</a></p>

<p align="center"><img src="handoff.svg" width="84" height="84" alt=""></p>

<h1 align="center">Git Handoff</h1>

<p align="center">代码写到一半交给 AI，回来看看从交接那一刻起，哪些文件又变了。</p>

<p align="center"><a href="https://github.com/missuxiao/git-handoff/releases">Alpha</a> &nbsp;·&nbsp; Node.js 22+ &nbsp;·&nbsp; Git &nbsp;·&nbsp; <a href="../LICENSE">MIT</a></p>

![演示：保存交接点，对比按钮改动，发现任务范围外新增的 GitHub Actions 工作流。](demo.gif)

你把按钮文案改成了“Save”，放进暂存区，又在 `button.txt` 里改成了“Save draft”。现在想让 AI 接着改，两份内容都可以留在原处。

```sh
handoff save before-edit --scope button.txt
# 让 AI 编辑，先别提交或切换分支。
handoff diff
handoff check
```

![暂存区仍是 Save，工作文件从 Save draft 改成 Save changes，范围外多了一个工作流。](handoff-zh.png)

按钮改好了，怎么还多了一个 GitHub Actions 工作流？

`diff` 把 `button.txt` 排在前面，因为它在交接时就有未提交的改动，交接后又变了。`check` 提醒你复核新增的工作流，它既超出了约定范围，又属于受保护的路径。

## 跑一遍演示

准备好 Git、Node.js 22 以上版本和 npm。在[发布页](https://github.com/missuxiao/git-handoff/releases)的 **Assets** 下下载 `git-handoff-source-*.zip`，解压后进入含有 `package.json` 的目录。如果用的是 Git 克隆，先运行 `npm run setup:local`，避免构建产物出现在 `git status` 里。

```sh
npm ci
npm run demo
```

演示会在临时仓库里重现上面的例子。`check` 发现工作流后返回 1，符合预期，整个演示成功时返回 0。

![检查示例，工作流需要复核，按钮文件在交接前就有改动。](check-zh.png)

`!` 表示需要复核，`i` 表示文件在交接前就有改动。只有 `i` 时检查会通过。

## diff 拿什么做对比？

暂存区和工作文件各自跟交接时的版本比较。上例中，暂存区一直是“Save”。如果把工作文件改回“Save draft”，按钮就会从差异报告里消失。

图中的文案用来解释例子。命令只列出路径和状态，无法判断谁改了文件、是否改了同一行。`handoff diff --json` 的 `overlapPaths` 会列出交接前后都改过的路径，每条只列一次。

## 约定这次只改哪里

```sh
handoff save "login" --scope src/login --scope test/login
# 完成登录功能后，提交前检查
handoff check
```

`--scope` 可重复使用。路径相对仓库根目录，用 `/` 分隔，区分大小写，可带末尾 `/`。按字面匹配文件或目录及其子路径，不用通配符。比如 `src/login` 包含 `src/login/form.ts`，不包含 `src/login-old/form.ts`。目录名里的方括号按原样匹配，例如 `--scope "app/users/[id]"`。

**范围不限制保存或编辑。** `diff` 仍显示全部可见变化。只要有变化的路径在所有约定范围之外，`check` 就列出它并返回退出码 1，提醒你复核。设了范围时，`save`、`list` 和 `check` 的 JSON 会包含 `scopes`，只有 `check` 额外列出 `outOfScopePaths`。

新版能读取旧检查点。带 `--scope` 的检查点使用新格式，请勿在同一工作树混用新旧版本。

## 常用命令

`handoff`、`git handoff` 和 `git-handoff` 指向同一个程序。无需配置 Git 别名。只想看最近一次交接，不用记任何编号。

| 命令 | 用途 |
| --- | --- |
| `handoff welcome` | 快速上手、只读自检或读懂回滚预览 |
| `handoff save [标签]` | 保存两层状态，可加 `--scope 路径`，返回短编号 |
| `handoff list` | 按时间倒序显示编号、分支和标签 |
| `handoff diff [编号]` | 对比当前工作树、分支和提交匹配的最新检查点，或指定编号 |
| `handoff check [编号]` | 报告范围外、受保护或超过 20 条路径的改动 |
| `handoff rollback [编号] --dry-run` | 只预览两层分别会如何变化，不执行恢复 |
| `handoff doctor` | 只读检查仓库、保存锁和检查点记录；不删锁、不自动修复 |

保存中断、没看到成功提示？先等其他保存结束，再运行 `handoff doctor` 和 `handoff list` 核对，避免重复保存。有锁不代表进程卡死；没有提示也不代表保存失败。

`doctor --json` 的 `checkpoints` 项会分别统计完整记录、仅有元数据、仅有 Git 引用、元数据无效和配对异常。保存期间的统计只是临时观察。如果检查时记录发生变化或无法完整读取，命令会报错，不会把未知数量写成零。不会自动删锁或修复。

### 不用猜编号

`save` 会给出可直接复制的命令。忘了就运行 `handoff list`，看标签旁边的短号。`*` 是不填编号时的默认项，`-` 表示当前分支或提交不匹配。

```text
$ handoff save "修改按钮文案"
已保存  a7c2  "修改按钮文案"
对比此处: handoff diff a7c2
```

短号通常为 4 位，不是完整编号的前四位。重号时 `list` 会显示更长的编号；旧短号不再唯一时会报错。自动化请用 `--json` 中的完整 `id`。JSON 可能包含本机路径、标签和文件名。

### 提交前检查

`handoff check` 按路径合并暂存区、工作区及未跟踪名单的增减。同一路径只算一次，重命名算旧、新两条。超出约定范围、超过 20 条，或出现下列路径时提示复核：

- 任意目录的 `.env` 或 `.env.*`，不含 `.env.example`；
- `package-lock.json`、`npm-shrinkwrap.json`、`yarn.lock`、`pnpm-lock.yaml`；
- 仓库根目录的 `.github/workflows/` 内文件。

它只报告，不拦截提交。**已存在的未跟踪 `.env` 仅改变内容时不会报警**，被忽略的未跟踪文件也不在范围内。退出码：0 成功（`diff` 有差异也算成功），1 检查需复核，2 执行错误。

### 只预览恢复范围

```sh
handoff rollback --dry-run
```

按暂存区和工作区分别列出修改、重建和冲突。在 `--json` 输出中，`remove` 只表示**拟移出暂存区**，不删除工作文件；`blocked` 表示需要人工复核，例如同名路径被占用，或新增文件的暂存版本在磁盘上没有相同副本。未跟踪文件没有内容备份。

**本版没有真正的回滚命令。** 不加 `--dry-run` 会拒绝执行。预览成功只表示已生成报告，不表示所有路径都可恢复。预览时请暂停其他编辑。

## 在自己的仓库里试用

这个预发行版还没发布到 npm。完成上面的 `npm ci` 后，在源码根目录用 PowerShell 执行以下命令，入口只在当前窗口生效，不修改全局配置：

```powershell
npm run build
$tool = (Resolve-Path ./dist/bin/cli.js).Path
function handoff { node $tool @args }
handoff --help
```

源码用户可在源码目录运行 `npm run welcome`。安装包提供的 `handoff` 在交互终端里直接打开欢迎页，也可运行 `handoff welcome`。用 ↑ ↓ 选择、回车确认，或直接按 `1` 看示例、`2` 做只读自检、`3` 读懂回滚预览。详情页可以直接按数字切换，按回车或 Esc 返回菜单，按 `Q` 退出。大字标识只在启动时显示一次。

命令提示、报告和演示跟随终端或系统语言，中文环境显示中文，其他环境显示英文。文件名、标签、命令和 `--json` 输出保持原样。在欢迎页按 `L` 可随时切换当前页面的语言，不写入偏好设置。示例不会自动执行；只有 `2` 会实际检查当前目录。

大字 HANDOFF 在加载包并启动欢迎页时显示，安装本身不弹窗。窄屏会缩小标识，设置 `NO_COLOR` 可关闭配色。管道、CI 或不足 26 列的终端只打印说明，不等按键。

如果已下载本地 `.tgz` 包，且不希望全局安装，可在包所在目录运行（文件名按实际版本替换）：

```powershell
$pkg = (Resolve-Path ./git-handoff-0.1.0-alpha.10.tgz).Path
npx --offline --yes --ignore-scripts --package="$pkg" -- handoff welcome
```

源码 ZIP 本身不是 Git 仓库。设置好入口后，切换到一个**已有提交、使用普通分支**的可信测试仓库，再执行开头的 `handoff save` 和 `handoff diff`。通过本地安装包安装后，可直接使用三个入口，无需定义函数。

### 如何读懂结果

```text
暂存区: 0
工作区: 1
  M "button.txt"
  + 未跟踪: "notes.txt"
```

`M` 修改、`A` 新增、`D` 删除。重命名按旧路径删除、新路径新增显示。这是**文件状态摘要**，不显示逐行补丁。两个区域都与各自的保存版本比较，同一文件可能出现两次。

## 使用边界

- 未跟踪文件只记录路径，不存内容；同名文件的内容变化不可见。忽略的未跟踪文件不扫描。已跟踪内容可能留在本机 Git 对象库，请避免用 `git push --mirror` 把本机检查点一起推送出去。检查点不能替代异地备份。
- 一个工作目录一次一个任务。并行请分开分支和工作目录（`git worktree`），不要边保存边编辑。暂不支持子模块、稀疏检出、分离 HEAD 或合并冲突等状态。
- 尚无实际写回、自定义规则或自动清理。目录迁移或记录损坏时会停止；存储与清理见[开发说明](plan.md)。

开发验证：`npm run typecheck`、`npm test`、`npm run test:pack`。`npm run setup:local` 对源码 ZIP 会直接跳过，只在源码仓库的 Git 本地排除文件中追加依赖、编译产物、覆盖率报告和打包文件的规则，不会改全局设置。测试在独立临时仓库运行。无第三方运行时依赖。

[参与贡献](../CONTRIBUTING.md) · [MIT](../LICENSE) © [chiyu](https://github.com/missuxiao)
