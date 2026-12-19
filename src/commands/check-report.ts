import type { check } from '../core/check.js';
import { display, language } from './text.js';

type Review = Awaited<ReturnType<typeof check>>;

export function formatCheck({ report, overlapPaths, hasUntracked }: Review, lang = language()): string {
  const zh = lang === 'zh';
  const verdict = report.ok ? (zh ? '通过' : 'Pass') : (zh ? '请复核' : 'Review');
  const lines = [
    `${verdict} · ${report.shortId}  ${display(report.label)}`,
    `${zh ? '变更路径' : 'Changed paths'}: ${report.files}`,
  ];
  if (report.scopes) lines.push(`${zh ? '任务范围' : 'Scope'}: ${report.scopes.map(display).join(', ')}`);
  if (report.overLimit) lines.push(`  ! ${zh ? '超过路径上限' : 'Path limit exceeded'}: ${report.maxFiles}`);

  const outside = new Set(report.outOfScopePaths);
  const protectedPaths = new Set(report.protectedPaths);
  const overlaps = new Set(overlapPaths);
  // Review first, then informational overlaps. Each path gets exactly one row.
  for (const path of new Set([...outside, ...protectedPaths, ...overlaps])) {
    const reasons = [];
    if (outside.has(path)) reasons.push(zh ? '超出范围' : 'Out of scope');
    if (protectedPaths.has(path)) reasons.push(zh ? '受保护' : 'Protected');
    const marker = reasons.length ? '!' : 'i';
    if (overlaps.has(path)) reasons.push(zh ? '交接前已有改动' : 'Unfinished at handoff');
    lines.push(`  ${marker} ${display(path)}  ·  ${reasons.join(' · ')}`);
  }
  if (hasUntracked) lines.push(zh ? '未跟踪文件只比较路径，不比较内容。' : 'Untracked files: names only, not contents.');
  if (report.files) lines.push(`${zh ? '查看全部变化' : 'All changes'}: handoff diff ${report.shortId}`);
  return lines.join('\n');
}
