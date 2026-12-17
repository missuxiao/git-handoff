# Git Handoff

简体中文 · [English](README.en.md) · [设计与边界](docs/plan.md) · [参与贡献](CONTRIBUTING.md)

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
| `handoff welcome` | 快速上手、只读自检或读懂回滚预览 |
| `handoff save [标签]` | 保存当前两层状态，返回短编号 |
| `handoff list` | 按时间倒序显示编号、分支和标签 |
| `handoff diff [编号]` | 对比当前工作树、分支和提交匹配的最新检查点，或指定编号 |
| `handoff check [编号]` | 报告受保护路径或超过 20 条路径的改动 |
| `handoff rollback [编号] --dry-run` | 只预览两层分别会如何变化，不执行恢复 |
| `handoff doctor` | 只读检查仓库、保存锁和检查点记录；不删锁、不自动修复 |

### 先看交接前就在改的文件

比如你已经改了 `button.ts`，交接后它又变了，同时新增了 `test.ts`。`handoff diff` 会把 `button.ts` 放在报告最前面，下面仍分开列出暂存区和工作区的变化。无需额外设置。

这只表示**同一路径**在交接前有未提交的已跟踪改动，交接后又有可见变化，不代表同一行被覆盖，也不能判断作者。`--json` 的 `overlapPaths` 按路径去重，不影响 `check` 的退出码。未跟踪文件仍只记录名字。

### 不用猜编号

`save` 会给出可直接复制的命令。忘了就运行 `handoff list`，看标签旁边的短号。`*` 是不填编号时的默认项，`-` 表示当前分支或提交不匹配。

```text
$ handoff save "改按钮前"
已保存 / Saved  a7c2  "改按钮前"
对比此处 / Compare: handoff diff a7c2
```

短号通常为 4 位，不是完整编号的前四位。重号时 `list` 会显示更长的编号；旧短号不再唯一时会报错。自动化请用 `--json` 中的完整 `id`。JSON 可能包含本机路径、标签和文件名。

### 提交前检查

`handoff check` 按路径合并暂存区、工作区及未跟踪名单的增减。同一路径只算一次，重命名算旧、新两条。超过 20 条，或出现下列路径时提示复核：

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

尚未发布到 npm。需要 Node.js 22+、npm 和 Git。在源码根目录用 PowerShell 执行以下命令，入口只在当前窗口生效，不修改全局配置：

```powershell
npm run setup:local  # 可选：仅源码贡献者使用，排除本地构建产物
npm ci
npm run welcome      # 自动编译，展示快速上手
$tool = (Resolve-Path ./dist/bin/cli.js).Path
function handoff { node $tool @args }
handoff --help
```

安装包提供的 `handoff` 在交互终端里直接打开欢迎页，也可运行 `handoff welcome`。用 ↑ ↓ 选择、回车确认，或直接按 `1` 看示例、`2` 做只读自检、`3` 读懂回滚预览。详情页可以直接按数字切换，按回车或 Esc 返回菜单，按 `Q` 退出。大字标识只在启动时显示一次。

欢迎页根据终端或系统语言显示中文或英文。按 `L` 可随时切换当前页面的语言，不写入偏好设置。示例不会自动执行；只有 `2` 会实际检查当前目录。

大字 HANDOFF 在加载包并启动欢迎页时显示，安装本身不弹窗。窄屏会缩小标识，设置 `NO_COLOR` 可关闭配色。管道、CI 或不足 26 列的终端只打印说明，不等按键。

如果已下载本地 `.tgz` 包，且不希望全局安装，可在包所在目录运行（文件名按实际版本替换）：

```powershell
$pkg = (Resolve-Path ./git-handoff-0.1.0-alpha.6.tgz).Path
npx --offline --yes --ignore-scripts --package="$pkg" -- handoff welcome
```

想先看效果？在源码目录运行 `npm run demo`。演示在一次性临时仓库中模拟改按钮时额外新增工作流文件，预期 `check` 返回 1，再预览恢复范围，演示验证成功后返回 0。

也可切换到一个**已有提交、使用普通分支**的可信测试仓库，执行上面的两条交接命令。通过本地安装包安装后，可直接使用三个入口，无需定义函数。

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
- 尚无实际写回、自定义规则或自动清理。目录迁移或记录损坏时会停止；存储与清理见[开发说明](docs/plan.md)。

开发验证：`npm run typecheck`、`npm test`、`npm run test:pack`。`setup:local` 只在源码仓库的 Git 本地排除文件中追加依赖、编译产物、覆盖率报告和打包文件的规则，不会改全局设置。测试在独立临时仓库运行。无第三方运行时依赖。

[MIT](LICENSE) © [chiyu](https://github.com/missuxiao)
