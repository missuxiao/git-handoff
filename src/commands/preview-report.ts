import type { previewRollback } from '../core/rollback.js';

type Plan = Awaited<ReturnType<typeof previewRollback>>;

const reasons = new Map([
  ['Index directory occupies the file path.', '暂存区已有同名目录。'],
  ['Index file occupies a parent directory.', '暂存区的文件占用了上级目录的位置。'],
  ['Unsafe path, file/directory collision or symbolic link.', '路径异常、文件和目录冲突，或遇到符号链接。'],
  ['Keep added working file; never delete it.', '保留新增的工作文件，不删除。'],
  ['Deleted path is occupied; do not overwrite it.', '原路径已被占用，不覆盖。'],
  ['Working path changed during preview.', '预览期间路径发生变化，请暂停编辑后重试。'],
  ['Non-regular Git entry.', '不是普通文件。'],
  ['Staged version may be the only copy. Back it up before unstaging.', '暂存版本可能是唯一副本，请先备份。'],
  ['Unsupported change or file type change.', '文件类型发生变化，或不支持此类改动。'],
]);

const labels = {
  restore: '拟还原 / restore',
  recreate: '拟重建 / recreate',
  remove: '仅移出暂存区，保留工作文件 / unstage only, keep working file',
  blocked: '需复核 / blocked',
};

function quote(value: string): string {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

export function formatPreview(plan: Plan): string {
  const blocked = plan.actions.filter(a => a.action === 'blocked').length;
  const lines = [`仅预览，未写入 / Preview only · ${plan.shortId}  ${quote(plan.label)}`];
  if (plan.actions.length) {
    lines.push(`拟变更项 / Proposed: ${plan.actions.length - blocked}  ·  需复核 / Review: ${blocked}`);
  } else if (!plan.addedUntracked.length && !plan.removedUntracked.length) {
    lines.push('没有可见变化 / No visible changes.');
  }
  for (const item of plan.actions) {
    const layer = item.layer === 'staged' ? '暂存区 / staged' : '工作区 / working';
    lines.push(`  ${layer} · ${labels[item.action]}  ${quote(item.path)}`);
    if (item.reason && item.reason !== 'Index only; keep working file.') {
      const translation = reasons.get(item.reason);
      lines.push(`    ${translation ? `${translation} / ${item.reason}` : quote(item.reason)}`);
    }
  }
  for (const path of plan.addedUntracked) lines.push(`  + 新增未跟踪，保留 / Keep untracked: ${quote(path)}`);
  for (const path of plan.removedUntracked) lines.push(`  - 不再列为未跟踪 / No longer untracked: ${quote(path)}`);
  for (const warning of plan.warnings) {
    if (blocked && warning === 'Some paths require manual review.') continue;
    if (warning === 'Untracked files are names only; contents cannot be restored.') {
      lines.push(`  ! 未跟踪文件只记路径，不能恢复内容 / ${warning}`);
    } else {
      lines.push(`  ! ${quote(warning)}`);
    }
  }
  return lines.join('\n');
}
