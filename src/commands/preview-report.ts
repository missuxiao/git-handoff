import { display as quote, language } from './text.js';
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
  zh: { restore: '拟还原', recreate: '拟重建', remove: '仅移出暂存区，保留工作文件', blocked: '需复核' },
  en: { restore: 'restore', recreate: 'recreate', remove: 'unstage only, keep working file', blocked: 'blocked' },
};

export function formatPreview(plan: Plan, lang = language()): string {
  const zh = lang === 'zh';
  const blocked = plan.actions.filter(a => a.action === 'blocked').length;
  const lines = [`${zh ? '仅预览，未写入' : 'Preview only'} · ${plan.shortId}  ${quote(plan.label)}`];
  if (plan.actions.length) {
    lines.push(`${zh ? '拟变更项' : 'Proposed'}: ${plan.actions.length - blocked}  ·  ${zh ? '需复核' : 'Review'}: ${blocked}`);
  } else if (!plan.addedUntracked.length && !plan.removedUntracked.length) {
    lines.push(zh ? '没有可见变化' : 'No visible changes.');
  }
  for (const item of plan.actions) {
    const layer = item.layer === 'staged' ? (zh ? '暂存区' : 'staged') : (zh ? '工作区' : 'working');
    lines.push(`  ${layer} · ${labels[lang][item.action]}  ${quote(item.path)}`);
    if (item.reason && item.reason !== 'Index only; keep working file.') {
      const translation = reasons.get(item.reason);
      lines.push(`    ${translation ? (zh ? translation : item.reason) : quote(item.reason)}`);
    }
  }
  for (const path of plan.addedUntracked) lines.push(`  + ${zh ? '新增未跟踪，保留' : 'Keep untracked'}: ${quote(path)}`);
  for (const path of plan.removedUntracked) lines.push(`  - ${zh ? '不再列为未跟踪' : 'No longer untracked'}: ${quote(path)}`);
  for (const warning of plan.warnings) {
    if (blocked && warning === 'Some paths require manual review.') continue;
    if (warning === 'Untracked files are names only; contents cannot be restored.') {
      lines.push(`  ! ${zh ? '未跟踪文件只记路径，不能恢复内容。' : warning}`);
    } else {
      lines.push(`  ! ${quote(warning)}`);
    }
  }
  return lines.join('\n');
}
