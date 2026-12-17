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
  ['Cannot open Git working tree. Check Git installation and repository.', '无法打开 Git 工作区，请检查 Git 安装和当前目录。'],
  ['Cannot resolve HEAD. Make an initial commit first.', '请先完成仓库的首次提交。'],
  ['Detached HEAD is not supported. Switch to a branch.', '请先切换到普通分支。'],
  ['Git operation in progress. Finish it first.', '请先完成正在进行的 Git 操作。'],
  ['Sparse checkout is not supported.', '暂不支持稀疏检出。'],
  ['Unresolved merge conflict.', '请先解决合并冲突。'],
  ['Unsupported index flags or conflicts.', '暂存区有不支持的标记或冲突。'],
  ['Submodules are not supported.', '暂不支持子模块。'],

  ['Check Git installation, permissions and repository state.', '请检查 Git 安装、权限和仓库状态。'],
  ['Git or working directory not found.', '找不到 Git 或工作目录。'],
  ['Git output exceeds 64 MiB.', 'Git 输出超过 64 MiB。'],
  ['Git snapshot failed. Check Git identity and index state.', '创建快照失败，请检查 Git 身份设置和暂存区。'],
  ['Custom Git repository or index environment is not supported.', '暂不支持用环境变量指定 Git 仓库或暂存区。'],
  ['Invalid checkpoint directory.', '检查点目录无效。'],
  ['Repository changed during save. Retry with no concurrent edits.', '保存时仓库发生变化，请暂停编辑后重试。'],
  ['Snapshot parent mismatch. Retry with no concurrent edits.', '快照的父提交不匹配，请暂停编辑后重试。'],
  ['Label must be at most 160 characters without control characters.', '标签最多 160 个字符，不能包含控制字符。'],
  ['Cannot acquire save.lock. Check directory permissions and other saves.', '无法获取保存锁，请检查目录权限或是否正在保存。'],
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
  if (lang === 'en') return message;
  const git = /^Git ([a-z-]+) failed\.$/.exec(message);
  return git ? `Git ${git[1]} 执行失败。` : translations.get(message) ?? message;
}
