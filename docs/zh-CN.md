<p align="center"><a href="../README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong> &nbsp;·&nbsp; <a href="ja.md">日本語</a></p>

<p align="center"><img src="handoff.svg" width="84" height="84" alt=""></p>

<h1 align="center">Git Handoff</h1>

<p align="center">代码写到一半交给 AI，回来看看从交接那一刻起，哪些文件又变了。</p>

<p align="center"><a href="https://github.com/missuxiao/git-handoff/releases/tag/v0.2.0-beta.1">Beta 1</a> &nbsp;·&nbsp; Node.js 22+ &nbsp;·&nbsp; Git &nbsp;·&nbsp; <a href="../LICENSE">MIT</a></p>

**[安装包 (.tgz)](https://github.com/missuxiao/git-handoff/releases/download/v0.2.0-beta.1/git-handoff-0.2.0-beta.1.tgz)** · [演示源码 (.zip)](https://github.com/missuxiao/git-handoff/releases/download/v0.2.0-beta.1/git-handoff-source-0.2.0-beta.1.zip) · [校验值](https://github.com/missuxiao/git-handoff/releases/download/v0.2.0-beta.1/SHA256SUMS.txt) · [反馈](https://github.com/missuxiao/git-handoff/issues/new)

```sh
npm install -g git-handoff
```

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

## 用 npm 安装或升级

准备好 Git 和 Node.js 22+，从 [npm](https://www.npmjs.com/package/git-handoff) 安装 Beta 1。

```sh
npm install -g git-handoff
handoff --version
handoff welcome --lang zh
```

离线安装时，先对照上方校验值核对安装包，再在下载目录运行 `npm install -g --offline --ignore-scripts ./git-handoff-0.2.0-beta.1.tgz`。

如果当前目录和工作区指向不同的 Git 仓库，或 HEAD 和分支不匹配，工具会拒绝保存。校验时请暂停其他写入：`verify` 和 `audit` 会在报告成功前复查文件信息，但不会锁住文件。

> **未跟踪文件只记录路径，无法恢复内容。**

## 跑一遍演示

解压[演示源码](https://github.com/missuxiao/git-handoff/releases/download/v0.2.0-beta.1/git-handoff-source-0.2.0-beta.1.zip)，进入含 `package.json` 的目录。演示只用临时仓库，不会改你的项目。 如果用的是 Git 克隆，先运行 `npm run setup:local`，避免构建产物出现在 `git status` 里。

```sh
npm ci
npm run demo
```

[分享一次真实交接](https://github.com/missuxiao/git-handoff/issues/new)。请写明系统、版本、预期、实际结果，以及报告有没有改变你提交前的决定。不要贴私人路径、代码或原始报告。

演示会在临时仓库里重现上面的例子。`check` 发现工作流后返回 1，符合预期，整个演示成功时返回 0。

![检查示例，工作流需要复核，按钮文件在交接前就有改动。](check-zh.png)

`!` 表示需要复核，`i` 表示文件在交接前就有改动。只有 `i` 时检查会通过。

在本开发版源码目录执行过 `npm ci` 后，运行 **`npm run demo:rescue`**。它会备份两个检查点，移走临时项目，模拟找不到 Git，再取回较早的工作区和暂存版本。只有演示里的临时数据会自动确认写入。

<p align="center"><img src="keeper-6c7db317b89f1a5a.svg" width="56" height="56" alt=""><br><em>守夜猫 Keeper「你放心去创造，我替你守着来时的路。」</em></p>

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

**alpha.2 新增：** `handoff list --current --search "UI" --limit 5` 显示最新的 5 条匹配记录。`--current` 只保留与当前工作树、分支和 HEAD 一致的检查点；`--search <literal>` 在标签中按字面查找子串，区分大小写，不解析正则表达式。先筛选，再用 `--limit N` 限制条数。三项可单用或组合，`list --vault` 不接受其中任何一项。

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

**alpha.3 新增** 只看数量、不显示路径和标签，用 `handoff diff --stat`；只看去重后的路径，用 `handoff diff --name-only`。两者不能同用。

`handoff check --max-files 5 --quiet` 只把本次路径上限从 20 改为 5，仍会检查任务范围和受保护路径。通过（退出码 0）和需要复核（1）都不打印内容；检查失败（2）会向标准错误输出原因。想知道为什么需要复核，去掉 `--quiet` 再跑一次。`--quiet` 不能与 `--json` 同用。

运行 `handoff coverage --vault "$HOME/handoff-vault"` 逐点核对工作区与暂存区两层。省略备份库时不核验备份。缺少备份、没有检查点或当前存在未跟踪文件时返回 1，校验失败返回 2。请暂停写入，保存后的修改不在核验范围内。

**逐版核验文件**　暂停写入后运行 `handoff history --file button.txt --vault "$HOME/handoff-vault" --verify`。无需 Git，读取各份清单，只核验两层中指定路径的文件内容。文件不存在和清单不可读分开报告。失败时返回 2 并保留部分结果，返回 0 也可能没有匹配。另存前请核对独立保留的摘要。

**离线体检**　暂停写入后运行 `handoff doctor --vault "$HOME/handoff-vault" --file button.txt`，无需 Git。逐个核验每份备份的工作区和暂存区。可选的路径只标出通过、失败或不存在，不缩小检查范围。清单不可读时该点未知。损坏、空库、未知文件或孤立对象返回 2。通过返回 0 并显示两层累计字节和库文件总长度。不会自动修复或删除。请独立保存摘要以核对历史。

保存要求 Git 元数据目录支持硬链接。中断可能留下锁或临时文件。请暂停其他写入，先运行 `handoff doctor`。记录与 Git 引用之间发生中断仍可能留下不完整配对。 若保存锁仍在，且只有一条缺引用的完整记录仍与临时文件硬链接，可用旧有效快照的完整 24 位编号运行 `diff` 或 `check`。列出和保存仍会停止。

保存时会要求 Git 将新对象和引用刷入磁盘，不改用户配置。Linux 上还会同步发布目录。如果最后的同步失败，检查点可能已经存在，请先运行 `handoff doctor` 和 `handoff list` 核对再重试。不能保证真实断电后数据完整。

在支持系统文件锁的本地文件系统上，Node 22.13 起（Node 23 需 23.4 起）若内置 SQLite 可用，保存期间会由临时工作线程持有系统锁，空的 `save.guard` 文件长期保留。仅当上次中断发生在只读阶段、归属证明匹配且清单完整，下次保存才会接手。更早的运行时或缺少 SQLite 时沿用独占创建。若仍被阻止，请暂停其他写入、保留现场，运行 `handoff doctor`。不要凭锁的年龄或进程号直接删除。

> 发布包 `0.2.0-alpha.11` 不显示保存进度，`handoff doctor` 也不检查 `save.guard`。但如果这个文件非空，`handoff save` 仍会拒绝保存。

在 Beta 1 中，如果 `save.guard` 异常，或 `save.guard-*` 文件阻止保存，`handoff doctor` 会返回退出码 2。同样的现场在发布包中可能返回 0。自检会保留这些文件，自检通过也不能保证下次保存一定成功。

交互终端中，保存超过一秒会显示当前步骤和用时。进度条表示已完成的步骤数。窄终端、管道、CI 和 `--json` 不显示进度。

在交互引导中按 Ctrl-C 会退出并返回 130。

检查时请暂停编辑和暂存。扫描未跟踪文件时 Git 发出警告，或比较期间检测到暂存区索引变化，`check` 都会返回 2。处理警告或等写入结束后再试。检查点记录含无效 UTF-8 时会拒绝读取。另存目录中如有名称规范化后冲突的同级项，`audit` 会拒绝通过。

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

**`rollback` 只预览，不会原地回滚。** 不加 `--dry-run` 会拒绝执行。预览成功只表示已生成报告，不表示所有路径都可恢复。预览时请暂停其他编辑。

## 在自己的仓库里试用

从源码使用：完成上面的 `npm ci` 后，在源码根目录用 PowerShell 执行以下命令，入口只在当前窗口生效，不修改全局配置：

```powershell
npm run build
$tool = (Resolve-Path ./dist/bin/cli.js).Path
function handoff { node $tool @args }
handoff --help
```

源码用户可在源码目录运行 `npm run welcome`。安装包提供的 `handoff` 在交互终端里直接打开欢迎页，也可运行 `handoff welcome`。用 ↑ ↓ 选择、回车确认，或直接按 `1` 看示例、`2` 做只读自检、`3` 读懂回滚预览。详情页可以直接按数字切换，按回车或 Esc 返回菜单，按 `Q` 退出。大字标识只在启动时显示一次。

用 `handoff --version` 确认当前版本。单次命令可加 `--lang zh` 或 `--lang en`，例如 `handoff history --file button.txt --lang zh`。

命令提示、报告和演示跟随终端或系统语言，中文环境显示中文，其他环境显示英文。文件名、标签、命令和 `--json` 输出保持原样。在欢迎页按 `L` 可随时切换当前页面的语言，不写入偏好设置。示例不会自动执行；只有 `2` 会实际检查当前目录。

大字 HANDOFF 在加载包并启动欢迎页时显示，安装本身不弹窗。窄屏会缩小标识，设置 `NO_COLOR` 可关闭配色。管道、CI 或不足 26 列的终端只打印说明，不等按键。

如果已有本地构建的 `.tgz` 包，且不希望全局安装，可在包所在目录运行（文件名按实际版本替换）：

```powershell
$pkg = (Resolve-Path ./git-handoff-0.2.0-beta.1.tgz).Path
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

## 备份检查点，另存一份副本

**`save` 只在当前仓库留个检查点，不是独立备份。** 趁仓库还在，给想保留的每个编号做一次 `backup`。暂存区和工作区都存，不受 `--scope` 限制，相同内容只存一次。要防硬盘损坏，请把整个备份目录连同隐藏文件放到另一块盘上。

**备份未加密。** `--vault` 和 `--out` 都用仓库外的绝对路径，父目录要已存在、可信且稳定，文件系统要支持硬链接。备份目录首次选新目录或空目录，以后可复用。

在原工作树里，用 `history` 按仓库根目录下的准确路径查编号，改过名就查旧路径。把 `ID` 换成要找的编号，用 `files` 看这一层有哪些文件。提交或切换分支后，仍能按旧编号查看、备份或另存；`diff` 和 `check` 仍要求分支和提交匹配。

```powershell
handoff history --file button.txt
handoff files ID --layer working
handoff backup ID --vault "$HOME/handoff-vault"
```

**`backup` 和 `recover` 第一次都只预览。** 核对编号、路径和内容范围，再在原命令末尾加 `--confirm TOKEN`，把 `TOKEN` 换成本次显示的确认码。条件变了就重新预览。备份成功后，把**清单 SHA-256** 单独收好，用它替换下文的 `MANIFEST_SHA`。

### 原项目没了，或者用不了 Git

用 Node.js 和这个开发版的 `handoff` 就能读取已有备份。`--vault` 填备份目录现在的路径。用 `list --vault` 重新查编号；列表不校验文件内容，`verify` 才会检查两层内容。下面取回的是暂存的“Save”，不是工作区的“Save draft”。

```powershell
handoff list --vault "$HOME/handoff-vault"
handoff verify ID --vault "$HOME/handoff-vault" --expect MANIFEST_SHA
handoff recover ID --vault "$HOME/handoff-vault" --expect MANIFEST_SHA --layer staged --file button.txt --out "$HOME/button-copy.txt"
```

确认预览后，`recover` 会校验来源，回读副本，在旁边生成回执 `button-copy.txt.handoff.json`。把**回执 SHA-256**（`receiptSha256`）单独收好，用它替换 `RECEIPT_SHA`。`audit` 填的是副本路径，不需要 Git 或备份目录。

```powershell
handoff audit --out "$HOME/button-copy.txt" --expect RECEIPT_SHA
```

要取回整层，把 `--file 文件名` 换成 `--tree`，`--out` 改用新目录名。原工作树还在时，去掉 `--vault` 和 `--expect` 两项即可直接另存，例如：

```powershell
handoff recover ID --layer working --tree --out "$HOME/working-copy"
```

- **别混用校验值。** `history` 和 `files` 也能加 `--vault` 离线查询。读取备份时，`verify`、`files`、`recover` 可用 `--expect` 核对清单；`audit` 核对的是回执，不是副本的 `sha256`。清单和回执都没有签名。没有另存的可信校验值，内容和记录对得上也不能证明来源。JSON 输出请妥善保管。
- **只另存，不原地回滚。** 副本和回执必须在备份目录外，且都不能已存在。操作期间别让其他程序替换目录。
- **只取 Git 保存的已跟踪普通文件原始内容。** 不含提交历史、未跟踪草稿、符号链接；不还原权限、检出时的换行转换或 LFS 实体。单文件预览加 `--json` 可看 Git 对象编号。路径不兼容或冲突时会停止。单文件最多 32 MiB；每层最多 512 MiB、2 万个文件和 2 万个目录。
- **中断后**可能留下 `.pending-*`，别编辑，它可能和正式文件指向同一份数据。用 `list --vault` 和 `verify` 核实备份。带 `.handoff-incomplete` 的目录或没有有效回执的副本不算成功，另选新路径重试。校验通过也不能保证突然断电后数据不丢。

## 使用边界

- 未跟踪文件只记录路径，不存内容；同名文件的内容变化不可见。忽略的未跟踪文件不扫描。已跟踪内容可能留在本机 Git 对象库，请避免用 `git push --mirror` 把本机检查点一起推送出去。检查点不能替代异地备份。
- 一个工作目录一次一个任务。并行请分开分支和工作目录（`git worktree`），不要边保存边编辑。暂不支持子模块、稀疏检出、分离 HEAD 或合并冲突等状态。
- 尚无原地回滚、自定义规则或自动清理。移动原工作树或损坏记录后，可能无法读取本地检查点；存储与清理见[开发说明](plan.md)。

开发验证：`npm run typecheck`、`npm test`、`npm run test:pack`。`npm run setup:local` 对源码 ZIP 会直接跳过，只在源码仓库的 Git 本地排除文件中追加依赖、编译产物、覆盖率报告和打包文件的规则，不会改全局设置。测试在独立临时仓库运行。无第三方运行时依赖。

[参与贡献](../CONTRIBUTING.md) · [MIT](../LICENSE) © [chiyu](https://github.com/missuxiao)
