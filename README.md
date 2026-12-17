# Git Handoff

简体中文 · [English](README.en.md) · [设计与边界](docs/plan.md) · [参与贡献](CONTRIBUTING.md)

**把写了一半的代码交给 AI，不用先提交或藏进 stash。** `handoff save` 划一道交接线，`handoff diff` 列出现在和交接时相比有哪些文件变了。

**第一次试用？** 需要 Node.js 22+、npm 和 Git。尚未发布到 npm。下载源码 ZIP 并解压，或克隆源码，在含 `package.json` 的目录运行：

```sh
npm ci
npm run demo
```

如果是 Git 克隆，建议在 `npm ci` 前先运行 `npm run setup:local`，避免构建产物出现在源码仓库的待提交列表。ZIP 用户不用做这一步。

演示会在临时仓库里改一个按钮、额外新增工作流文件，再报告哪些改动需要复核。它不需要你提供项目。想自己操作，先按下方「本地试用」设置 `handoff` 命令，再进入一个已有提交的 Git 仓库：

```sh
handoff save "调整战斗系统"
# 让 AI 编辑，先不要提交或切分支
handoff diff
```

提交前运行 `handoff check`。下面是 `npm run demo` 的报告示例（按实际输出排版）。同一路径的提醒合并在一行：`!` 表示需要复核，`i` 提示交接前就有改动，单独出现不会导致检查失败。报告跟随终端或系统语言。`check --json` 保留原有检查字段；脚本要取重叠路径请用 `diff --json`。

![检查示例：工作流文件既超出任务范围又受保护，按钮文件在交接前已有改动](docs/check-zh.png)

## `save` 怎么知道我之前改过什么？

假设战斗系统的 `src/combat.ts` 里，攻击力上次提交时是 100。你调到 120，还没提交就交给了 AI。回来一看，攻击力是 150。

```mermaid
flowchart LR
    A["上次提交：100"] -->|未提交的改动| B["save 交接线：120"]
    B -->|diff 对比| C["现在：150"]
```

`diff` 把 `src/combat.ts` 放在最前面，因为它**交接时就有未提交的改动，交接后又变了**。下面分别列出暂存区和工作区相对各自保存版本的变化。报告只显示路径和状态，不显示攻击力数值。

工具只比较这三个时点，不知道过去做过哪些操作，也不能判断是谁改的、是否改了同一行。假设只有攻击力在变，暂存区没动：

- 交接后一直是 120，或改到 150 又改回 120：`diff` 都看不到变化。
- 交接前已经提交了 120，交接后改到 150：只列为普通变化，不置顶。
- 交接后改回上次提交的 100：和交接时的 120 不同，仍会置顶。

`diff --json` 用 `overlapPaths` 列出这些重叠路径，每条只列一次。重叠本身不会让 `check` 要求复核。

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

### 不用猜编号

`save` 会给出可直接复制的命令。忘了就运行 `handoff list`，看标签旁边的短号。`*` 是不填编号时的默认项，`-` 表示当前分支或提交不匹配。

```text
$ handoff save "调整战斗系统"
已保存 / Saved  a7c2  "调整战斗系统"
对比此处 / Compare: handoff diff a7c2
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

按暂存区和工作区分别列出修改、重建和冲突。`remove` 只表示**拟移出暂存区**，不删除工作文件；`blocked` 表示需要人工复核，例如同名路径被占用，或新增文件的暂存版本在磁盘上没有相同副本。未跟踪文件没有内容备份。

**本版没有真正的回滚命令。** 不加 `--dry-run` 会拒绝执行。预览成功只表示已生成报告，不表示所有路径都可恢复。预览时请暂停其他编辑。

## 本地试用 · Alpha

完成上面的 `npm ci` 后，在源码根目录用 PowerShell 执行以下命令，入口只在当前窗口生效，不修改全局配置：

```powershell
npm run build
$tool = (Resolve-Path ./dist/bin/cli.js).Path
function handoff { node $tool @args }
handoff --help
```

源码用户可在源码目录运行 `npm run welcome`。安装包提供的 `handoff` 在交互终端里直接打开欢迎页，也可运行 `handoff welcome`。用 ↑ ↓ 选择、回车确认，或直接按 `1` 看示例、`2` 做只读自检、`3` 读懂回滚预览。详情页可以直接按数字切换，按回车或 Esc 返回菜单，按 `Q` 退出。大字标识只在启动时显示一次。

欢迎页根据终端或系统语言显示中文或英文。按 `L` 可随时切换当前页面的语言，不写入偏好设置。示例不会自动执行；只有 `2` 会实际检查当前目录。

大字 HANDOFF 在加载包并启动欢迎页时显示，安装本身不弹窗。窄屏会缩小标识，设置 `NO_COLOR` 可关闭配色。管道、CI 或不足 26 列的终端只打印说明，不等按键。

如果已下载本地 `.tgz` 包，且不希望全局安装，可在包所在目录运行（文件名按实际版本替换）：

```powershell
$pkg = (Resolve-Path ./git-handoff-0.1.0-alpha.9.tgz).Path
npx --offline --yes --ignore-scripts --package="$pkg" -- handoff welcome
```

源码 ZIP 本身不是 Git 仓库。设置好入口后，切换到一个**已有提交、使用普通分支**的可信测试仓库，再执行开头的 `handoff save` 和 `handoff diff`。通过本地安装包安装后，可直接使用三个入口，无需定义函数。

### 如何读懂结果

```text
暂存区 / Staged: 0
工作区 / Working: 1
  M "src/combat.ts"
  + 未跟踪 / Untracked: "notes.txt"
```

`M` 修改、`A` 新增、`D` 删除。重命名按旧路径删除、新路径新增显示。这是**文件状态摘要**，不显示逐行补丁。两个区域都与各自的保存版本比较，同一文件可能出现两次。

## 使用边界

- 未跟踪文件只记录路径，不存内容；同名文件的内容变化不可见。忽略的未跟踪文件不扫描。已跟踪内容可能留在本机 Git 对象库，检查点不是异地备份。
- 一个工作目录一次一个任务。并行请分开分支和工作目录（`git worktree`），不要边保存边编辑。暂不支持子模块、稀疏检出、分离 HEAD 或合并冲突等状态。
- 尚无实际写回、自定义规则或自动清理。目录迁移或记录损坏时会停止；存储与清理见[开发说明](docs/plan.md)。

开发验证：`npm run typecheck`、`npm test`、`npm run test:pack`。`npm run setup:local` 对源码 ZIP 会直接跳过，只在源码仓库的 Git 本地排除文件中追加依赖、编译产物、覆盖率报告和打包文件的规则，不会改全局设置。测试在独立临时仓库运行。无第三方运行时依赖。

[MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
