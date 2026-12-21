import { lockError } from '../core/save-lock.js';
import type { doctor } from '../core/doctor.js';

export function diagnostic(check: Awaited<ReturnType<typeof doctor>>['checks'][number], lang: 'zh' | 'en') {
  const [zh, en] = check.message.split(' / ');
  if (lang === 'en') return en ?? zh;
  if (check.name === 'repository' && !check.ok) {
    return errorText(en, lang);
  }
  return zh;
}

const translations = new Map([
  ['Checkpoint may exist. Cannot confirm disk sync. Run handoff doctor and handoff list before retrying.', '检查点可能已经创建，无法确认写盘完成。请先运行 handoff doctor 和 handoff list 核对后再重试。'],
  ['Source integrity check failed.', '来源内容校验失败。'],
  ['Invalid backup or recovery options. See handoff --help.', '备份或另存参数无效，请查看 handoff --help。'],
  ['Expected a 64-digit hexadecimal SHA-256.', 'SHA-256 应为 64 位十六进制字符。'],
  ['Use an absolute path with an existing, trusted parent outside Git.', '请用绝对路径，父目录须已存在、可信且在 Git 仓库外。'],
  ['Choose a directory outside backups and unfinished exports.', '请选择备份和未完成导出目录之外的位置。'],
  ['Unsupported path in snapshot.', '快照中有不支持的路径。'],
  ['Conflicting paths in snapshot.', '快照内有冲突的路径。'],
  ['Invalid snapshot metadata.', '快照元数据无效。'],
  ['Invalid snapshot file record.', '快照文件记录无效。'],
  ['Invalid or oversized snapshot layer.', '快照层无效或文件过多。'],
  ['Too many snapshot directories.', '快照目录过多。'],
  ['Snapshot layer exceeds 512 MiB.', '单层快照超过 512 MiB。'],
  ['Snapshot metadata is too large.', '快照元数据过大。'],
  ['Copy limit: 32 MiB.', '单文件上限为 32 MiB。'],
  ['No matching checkpoint in this worktree. Run handoff list.', '当前工作树没有这个检查点，请运行 handoff list。'],
  ['No regular file in this checkpoint layer.', '该检查点的所选层里没有这个普通文件。'],
  ['Only regular tracked files with readable sizes can be exported.', '只能另存可读取大小的已跟踪普通文件。'],
  ['Choose a regular file or tree and a layer.', '请选择工作区或暂存区，并指定一个普通文件或整层。'],
  ['Choose one regular tracked file and a layer.', '请选择已跟踪的普通文件及所在层。'],
  ['Invalid backup ID. List the vault for available IDs.', '备份编号无效，请用 handoff list --vault 查看可用编号。'],
  ['Missing or ambiguous backup ID. List the vault for available IDs.', '备份编号不存在或不唯一，请用 handoff list --vault 查看可用编号。'],
  ['Invalid or damaged backup manifest.', '备份清单无效或已损坏。'],
  ['Use a new backup directory or an existing Git Handoff vault.', '请用新目录、空目录或已有的 Git Handoff 备份库。'],
  ['Backup does not match the expected SHA-256.', '备份清单与指定的 SHA-256 不一致。'],
  ['Backup content integrity check failed.', '备份内容校验失败。'],
  ['Invalid compressed backup data.', '压缩的备份数据无效。'],
  ['Cannot compress backup data.', '无法压缩备份数据。'],
  ['Cannot safely read backup file.', '无法安全读取备份文件。'],
  ['Cannot safely read exported file.', '无法安全读取导出的副本。'],
  ['Cannot safely publish backup file.', '无法安全写入备份，请检查权限、硬链接支持和临时文件。'],
  ['Cannot safely publish file.', '无法安全写入文件。'],
  ['Missing or invalid recovery receipt.', '回执缺失、无效或与指定摘要不符。'],
  ['Export does not match its receipt.', '导出的副本与回执不一致。'],
  ['Incomplete export. Use a new destination to retry.', '导出未完成，请换新位置重试。'],
  ['Export failed. Check the destination for incomplete or pending files; retry at a new path.', '导出失败。请检查目标位置的残留副本或临时文件，换新路径重试。'],
  ['Destination exists. Nothing overwritten.', '目标已存在，未覆盖任何文件。'],
  ['Confirmation does not match this preview.', '确认码与当前预览不一致，请重新预览。'],
  ['Preview changed. Start over.', '预览内容已变化，请重新预览。'],
  ['Cannot open Git working tree. Check Git installation and repository.', '无法打开 Git 工作区，请检查 Git 安装和当前目录。'],
  ['Cannot resolve HEAD. Make an initial commit first.', '请先完成仓库的首次提交。'],
  ['Working tree and starting directory use different Git directories.', '当前目录和工作区指向不同的 Git 仓库，请检查工作区配置。'],
  ['Cannot match branch and HEAD. Check the current branch and its first commit.', '分支与 HEAD 不匹配，请确认分支已有提交、操作期间未切换分支。'],
  ['Detached HEAD is not supported. Switch to a branch.', '请先切换到普通分支。'],
  ['Git operation in progress. Finish it first.', '请先完成正在进行的 Git 操作。'],
  ['Sparse checkout is not supported.', '暂不支持稀疏检出。'],
  ['Unresolved merge conflict.', '请先解决合并冲突。'],
  ['Unsupported index flags or conflicts.', '暂存区有不支持的标记或冲突。'],
  ['Submodules are not supported.', '暂不支持子模块。'],

  ['Check Git installation, permissions and repository state.', '请检查 Git 安装、权限和仓库状态。'],
  ['Git or working directory not found.', '找不到 Git 或工作目录。'],
  ['Git output exceeds 64 MiB.', 'Git 输出超过 64 MiB。'],
  ['Incomplete Git path listing.', 'Git 返回的路径列表不完整，请重试。'],
  ['Git snapshot failed. Check Git identity and index state.', '创建快照失败，请检查 Git 身份设置和暂存区。'],
  ['Custom Git repository or index environment is not supported.', '暂不支持用环境变量指定 Git 仓库或暂存区。'],
  ['Invalid checkpoint directory.', '检查点目录无效。'],
  ['Repository changed during save. Retry with no concurrent edits.', '保存时仓库发生变化，请暂停编辑后重试。'],
  ['Snapshot parent mismatch. Retry with no concurrent edits.', '快照的父提交不匹配，请暂停编辑后重试。'],
  ['Label must be at most 160 characters without control characters.', '标签最多 160 个字符，不能包含控制字符。'],
  ['Incomplete or invalid checkpoint. Check local metadata, repository location and refs/git-handoff/.', '检查点不完整或无效，请检查本地元数据、仓库位置和 refs/git-handoff/。'],
  ['Missing checkpoint metadata. Inspect local checkpoint storage.', '缺少检查点元数据，请检查本地存储。'],
  ['Invalid checkpoint ID. Use a 4–16 digit short ID or the full 24 hex digits.', '编号无效，请用 4–16 位短编号或完整的 24 位十六进制编号。'],
  ['Ambiguous checkpoint ID. Run handoff list for a longer ID.', '编号不唯一，请运行 handoff list 查看更长的编号。'],
  ['No matching checkpoint for this worktree, branch and HEAD. Run handoff list or handoff save.', '当前工作树、分支和提交没有匹配的检查点。请运行 handoff list 或 handoff save。'],
  ['Ambiguous latest checkpoint. Specify an ID.', '有多个最新检查点，请指定编号。'],
  ['Malformed Git diff output.', 'Git 差异输出格式异常。'],
  ['Repository changed during diff. Retry without concurrent edits.', '对比时仓库发生变化，请暂停编辑后重试。'],
  ['Cannot inspect Git file modes.', '无法检查 Git 文件模式。'],
  ['--scope is only valid for save.', '--scope 只能用于 save。'],
  ['--dry-run is only valid for rollback.', '--dry-run 只能用于 rollback。'],
  ['Too many arguments. See --help.', '参数过多，请查看 handoff --help。'],
  ['Unknown command. See handoff --help.', '未知命令，请查看 handoff --help。'],
  ['Cannot access local checkpoint storage.', '无法访问本地检查点存储。'],
]);

// Keep the original diagnostics for JSON clients. Only translate known messages.
export function errorText(message: string, lang: 'zh' | 'en'): string {
  if (message.startsWith('范围请用仓库根目录下的相对路径 / ')) {
    return lang === 'zh' ? '范围请用仓库根目录下的相对路径，例如 --scope src/login。' : message.split(' / ')[1];
  }
  if (message.startsWith('仅支持预览 / ')) {
    return lang === 'zh' ? '仅支持预览：handoff rollback [id] --dry-run' : message.split(' / ')[1];
  }
  if (message === lockError) {
    return lang === 'zh'
      ? '无法获取保存锁。请等待其他保存结束，检查目录权限并运行 handoff doctor。请勿手动删除锁文件。'
      : 'Cannot acquire save.lock. Wait for other saves to finish, check directory permissions and run handoff doctor. Do not delete lock files manually.';
  }
  if (lang === 'en') return message;
  const git = /^Git ([a-z-]+) failed\.$/.exec(message);
  return git ? `Git ${git[1]} 执行失败。` : translations.get(message) ?? message;
}
