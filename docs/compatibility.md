# 0.2.0 兼容约定

以 0.2.0-alpha.11 的公开行为为基线。进入 Beta 前，后续改动须兼容下列约定。这里冻结的是脚本和数据依赖的行为。帮助排版、翻译、内部实现和 Git 进程数仍可调整。

## 命令和退出码

- 保留 handoff、git-handoff、git handoff 入口。现有命令、参数、默认行为和互斥条件以该标签的帮助和测试为准。保留 welcome、save、list、diff、check、doctor、coverage、backup、verify、history、files、recover、audit 及只预览的 rollback --dry-run。
- 0 表示命令完成。check 的 1 表示需要复核，包括受保护路径、超出范围或文件数超限。声明范围不会取消受保护路径提醒。coverage 的 1 表示无检查点、有未跟踪文件或缺少备份。2 表示出错或诊断失败。交互引导中 Ctrl-C 为 130。
- check --quiet 在 0 和 1 时保持静默，2 时保留错误。--json 的正常结果写到 stdout。抛出的命令错误在 stderr 返回含字符串 error 的对象，已生成的失败诊断仍可在 stdout 给出报告。自动化应先读退出码，避免解析本地化提示。
- backup、recover 先预览，确认令牌只用于原请求。保留 --expect 校验、分层导出、新目标路径和收据检查。

## JSON 和持久化

- 保持现有输出的对象或数组形状、字段名、类型、可选条件及含义。允许增加可选信息，调用方应忽略不认识的输出字段。保存返回完整 id 和显示用 shortId，持久定位用完整 id。diff 的 staged、working、addedUntracked、removedUntracked 保持分开。check 的 scopes 和 outOfScopePaths 仅在有范围时出现。
- 检查点 v1 无范围，v2 带 scopes。保留原编号、引用、元数据和暂存/工作两层的含义。未跟踪文件只存路径。备份清单 v1 保留原快照、对象、摘要、压缩兼容性。导出收据 v1 保留 .handoff.json 后缀、字段、摘要计算和校验语义。锁、临时文件和本机目录布局不作为脚本 API。
- 不在原版本下改变持久化格式。确需不兼容改动时先明确新版本，说明迁移和降级限制，提供旧数据读取与拒绝未知格式的验证。禁止静默重写旧记录或为了测试通过直接替换基线。

## 复核

先在仓库根目录运行 npm run typecheck、npm test 和 npm run test:pack。test/contract.mjs 检查代表性的字段、类型和存储版本。把两个 GitHub Release 的原始 tgz 放入同一目录，运行 node test/upgrade.mjs <目录>。测试固定包摘要，在临时仓库从 alpha.10 升到 alpha.11，检查两种检查点和两层导出。再把本次构建打包并独立安装，读取两版检查点、核对旧收据并从两份备份分别导出。再用已发布的 alpha.11 回读本次构建生成的 v1 和 v2 检查点，验证范围、备份及收据，并导出两层草稿。反向验证只覆盖约定内的格式，新增版本应追加相应的升级用例。涉及命令或数据的变更仍需逐项审阅行为差异。
