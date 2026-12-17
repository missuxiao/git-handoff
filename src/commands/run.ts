import { parseArgs } from 'node:util';
import { check } from '../core/check.js';
import { checkpointMenu, save } from '../core/checkpoint.js';
import { doctor } from '../core/doctor.js';
import { diff } from '../core/diff.js';
import { previewRollback } from '../core/rollback.js';
import { formatPreview } from './preview-report.js';
import { welcome } from './welcome.js';

const help = `Git Handoff · AI 编程前后对比 / Compare a Git handoff
  handoff welcome        使用引导 / Quick start
  handoff save [label] [--scope path]...
                         保存检查点 / Save a checkpoint
  --scope src/login      可重复，仓库根相对路径 / Repeatable repo-relative path for check
  handoff list           列出短编号 / List checkpoints and short IDs
  handoff diff [id]      对比最近或指定检查点 / Compare file status
  handoff check [id]     检查范围、受保护路径及数量 / Check scope, protected paths and count
  handoff rollback [id] --dry-run
                         仅预览，不改文件 / Preview only, no writes
  handoff doctor         只读自检 / Diagnose repository and checkpoints

--json  机器可读输出 / Machine-readable output
退出码 / Exit: 0 OK · 1 check: review changes · 2 error
Aliases: git handoff, git-handoff
Untracked: names only, not contents. 未跟踪文件只记录路径，不备份内容。`;

function display(value: string) {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

function printScopes(scopes?: string[]) {
  if (scopes) console.log(`  任务范围 / Scope: ${scopes.map(display).join(', ')}`);
}

export async function run(args: string[]) {
  try {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
      scope: { type: 'string', multiple: true },
      'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) return console.log(help);
    if (!args.length) {
      if (process.stdin.isTTY && process.stdout.isTTY) return await welcome(process.cwd());
      return console.log(help);
    }
    const [command, arg] = positionals;
    if (values.scope && command !== 'save') throw new Error('--scope is only valid for save.');
    if (values['dry-run'] && command !== 'rollback') throw new Error('--dry-run is only valid for rollback.');
    if (positionals.length > 2 || (['list', 'doctor', 'welcome'].includes(command) && arg !== undefined)) {
      throw new Error('Too many arguments. See --help.');
    }
    const cwd = process.cwd();
    if (command === 'welcome') {
      if (values.json) return console.log(JSON.stringify({ name: 'Git Handoff', quickStart: ['handoff save', 'handoff diff', 'handoff check'] }));
      await welcome(cwd);
    } else if (command === 'rollback') {
      if (!values['dry-run']) throw new Error('仅支持预览 / Preview only: handoff rollback [id] --dry-run');
      const plan = await previewRollback(cwd, arg);
      if (values.json) return console.log(JSON.stringify(plan));
      console.log(formatPreview(plan));
    } else if (command === 'save') {
      const point = await save(cwd, arg, values.scope);
      if (values.json) return console.log(JSON.stringify(point));
      console.log(`已保存 / Saved  ${point.shortId}  ${display(point.label)}`);
      printScopes(point.scopes);
      console.log(`对比此处 / Compare: handoff diff ${point.shortId}`);
      if (point.untracked.length) {
        console.log(`未跟踪，仅记录路径 / Names only, not backed up: ${point.untracked.length}`);
        for (const path of point.untracked) console.log(`  ? ${display(path)}`);
      }
    } else if (command === 'list') {
      const points = checkpointMenu(cwd);
      if (values.json) return console.log(JSON.stringify(points));
      if (!points.length) return console.log('暂无检查点 / No checkpoints. → handoff save');
      console.log('  ID    标签 / Label · 时间 / UTC · 分支 / Branch');
      for (const p of points) {
        const marker = p.isDefault ? '*' : p.available ? ' ' : '-';
        console.log(`${marker} ${p.shortId}  ${display(p.label)}  ${p.createdAt}  ${display(p.branch.replace(/^refs\/heads\//, ''))}@${p.head.slice(0, 8)}`);
        printScopes(p.scopes);
      }
      console.log('* 默认 / Default    - 不匹配当前分支或提交 / Unavailable');
      const example = points.find(p => p.available);
      if (!example) console.log('当前没有匹配项 / No match. → handoff save');
      else console.log(`指定对比 / Compare: handoff diff ${example.shortId}`);
    } else if (command === 'check') {
      const report = await check(cwd, arg);
      if (!report.ok) process.exitCode = 1;
      if (values.json) return console.log(JSON.stringify(report));
      console.log(`检查点 / Checkpoint  ${report.shortId}  ${display(report.label)}`);
      console.log(`${report.ok ? '通过 / Pass' : '请复核 / Review'} · 变更路径 / Changed paths: ${report.files}`);
      printScopes(report.scopes);
      for (const path of report.outOfScopePaths ?? []) console.log(`  ! 超出范围 / Out of scope: ${display(path)}`);
      if (report.overLimit) console.log(`  ! 超过上限 / Limit exceeded: ${report.maxFiles}`);
      for (const path of report.protectedPaths) console.log(`  ! 受保护 / Protected: ${display(path)}`);
    } else if (command === 'diff') {
      const d = await diff(cwd, arg);
      if (values.json) return console.log(JSON.stringify(d));
      console.log(`检查点 / Checkpoint  ${d.shortId}  ${display(d.label)}`);
      if (d.overlapPaths.length) {
        console.log(`交接前已有改动，之后又变化 / Changed before and after handoff: ${d.overlapPaths.length}`);
        for (const path of d.overlapPaths) console.log(`  ! ${display(path)}`);
      }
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
    } else throw new Error('Unknown command. See handoff --help.');
  } catch (e) {
    const message = e instanceof Error && !('path' in e) ? e.message : 'Cannot access local checkpoint storage.';
    console.error(args.includes('--json') ? JSON.stringify({ error: message }) : `错误 / Error: ${display(message)}`);
    process.exitCode = 2;
  }
}
