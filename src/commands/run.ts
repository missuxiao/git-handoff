import { parseArgs } from 'node:util';
import { list, save, withShortIds } from '../core/checkpoint.js';
import { doctor } from '../core/doctor.js';
import { diff } from '../core/diff.js';

const help = `Git Handoff · AI 编程前后对比 / Compare a Git handoff
  handoff save [label]   保存检查点 / Save a checkpoint
  handoff list           列出短编号 / List checkpoints and short IDs
  handoff diff [id]      对比最近或指定检查点 / Compare file status
  handoff doctor         只读自检 / Diagnose repository and checkpoints

--json  机器可读输出 / Machine-readable output
Aliases: git handoff, git-handoff
Untracked: names only, not contents. 未跟踪文件只记录路径，不备份内容。`;

function display(value: string) {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

export async function run(args: string[]) {
  try {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help || !args.length) return console.log(help);
    const [command, arg] = positionals;
    if (positionals.length > 2 || ((command === 'list' || command === 'doctor') && arg !== undefined)) {
      throw new Error('Too many arguments. See --help.');
    }
    const cwd = process.cwd();
    if (command === 'save') {
      const point = await save(cwd, arg);
      if (values.json) return console.log(JSON.stringify(point));
      console.log(`已保存 / Saved  ${point.shortId}  ${display(point.label)}`);
      if (point.untracked.length) {
        console.log(`未跟踪，仅记录路径 / Names only, not backed up: ${point.untracked.length}`);
        for (const path of point.untracked) console.log(`  ? ${display(path)}`);
      }
    } else if (command === 'list') {
      const points = withShortIds(await list(cwd));
      if (values.json) return console.log(JSON.stringify(points));
      if (!points.length) console.log('暂无检查点 / No checkpoints.');
      for (const p of points) console.log(`${p.shortId}  ${p.createdAt}  ${display(p.branch)}@${p.head.slice(0, 8)}  ${display(p.label)}`);
    } else if (command === 'diff') {
      const d = await diff(cwd, arg);
      if (values.json) return console.log(JSON.stringify(d));
      console.log(`检查点 / Checkpoint  ${d.id}`);
      for (const [title, changes] of [['暂存区 / Staged', d.staged], ['工作区 / Working', d.working]] as const) {
        console.log(`${title}: ${changes.length}`);
        for (const c of changes) console.log(`  ${c.status} ${display(c.path)}`);
      }
      for (const path of d.addedUntracked) console.log(`  + 未跟踪 / Untracked: ${display(path)}`);
      for (const path of d.removedUntracked) console.log(`  - 移出未跟踪列表 / No longer untracked: ${display(path)}`);
    } else if (command === 'doctor') {
      const report = await doctor(cwd);
      if (!report.ok) process.exitCode = 2;
      if (values.json) return console.log(JSON.stringify(report));
      for (const c of report.checks) console.log(`${c.ok ? '[OK]' : '[!]'} ${c.name}: ${c.message}`);
    } else throw new Error('Expected save, list, diff or doctor. See --help.');
  } catch (e) {
    const message = e instanceof Error && !('path' in e) ? e.message : 'Cannot access local checkpoint storage.';
    console.error(args.includes('--json') ? JSON.stringify({ error: message }) : `错误 / Error: ${display(message)}`);
    process.exitCode = 2;
  }
}
