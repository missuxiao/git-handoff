import { formatCheck } from './check-report.js';
import { diagnostic, errorText } from './diagnostics.js';
import { display, language } from './text.js';
import { parseArgs } from 'node:util';
import { check } from '../core/check.js';
import { checkpointMenu, save } from '../core/checkpoint.js';
import { doctor } from '../core/doctor.js';
import { diff } from '../core/diff.js';
import { previewRollback } from '../core/rollback.js';
import { formatPreview } from './preview-report.js';
import { welcome } from './welcome.js';

function help(zh: boolean) {
  return `Git Handoff · ${zh ? 'AI 编程前后对比' : 'Compare a Git handoff'}
  handoff welcome        ${zh ? '使用引导' : 'Quick start'}
  handoff save [label] [--scope path]...
                         ${zh ? '保存检查点' : 'Save a checkpoint'}
  --scope src/login      ${zh ? '可重复，路径相对仓库根目录' : 'Repeatable repo-relative path for check'}
  handoff list           ${zh ? '列出检查点和短编号' : 'List checkpoints and short IDs'}
  handoff diff [id]      ${zh ? '对比最近或指定检查点' : 'Compare file status'}
  handoff check [id]     ${zh ? '检查范围、受保护路径及数量' : 'Check scope, protected paths and count'}
  handoff rollback [id] --dry-run
                         ${zh ? '仅预览，不改文件' : 'Preview only, no writes'}
  handoff doctor         ${zh ? '只读自检' : 'Diagnose repository and checkpoints'}

--json  ${zh ? '机器可读输出' : 'Machine-readable output'}
${zh ? '退出码: 0 成功 · 1 需复核 · 2 错误' : 'Exit: 0 OK · 1 check: review changes · 2 error'}
${zh ? '别名' : 'Aliases'}: git handoff, git-handoff
${zh ? '未跟踪文件只记录路径，不备份内容。' : 'Untracked: names only, not contents.'}`;
}

export async function run(args: string[]) {
  const lang = language();
  const zh = lang === 'zh';
  function printScopes(scopes?: string[]) {
    if (scopes) console.log(`  ${zh ? '任务范围' : 'Scope'}: ${scopes.map(display).join(', ')}`);
  }
  try {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
      scope: { type: 'string', multiple: true },
      'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) return console.log(help(zh));
    if (!args.length) {
      if (process.stdin.isTTY && process.stdout.isTTY) return await welcome(process.cwd());
      return console.log(help(zh));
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
      console.log(`${zh ? '已保存' : 'Saved'}  ${point.shortId}  ${display(point.label)}`);
      printScopes(point.scopes);
      console.log(`${zh ? '对比此处' : 'Compare'}: handoff diff ${point.shortId}`);
      if (point.untracked.length) {
        console.log(`${zh ? '未跟踪，仅记录路径' : 'Names only, not backed up'}: ${point.untracked.length}`);
        for (const path of point.untracked) console.log(`  ? ${display(path)}`);
      }
    } else if (command === 'list') {
      const points = checkpointMenu(cwd);
      if (values.json) return console.log(JSON.stringify(points));
      if (!points.length) return console.log(zh ? '暂无检查点 → handoff save' : 'No checkpoints. → handoff save');
      console.log(zh ? '  编号  标签 · 时间 (UTC) · 分支' : '  ID    Label · UTC · Branch');
      for (const p of points) {
        const marker = p.isDefault ? '*' : p.available ? ' ' : '-';
        console.log(`${marker} ${p.shortId}  ${display(p.label)}  ${p.createdAt}  ${display(p.branch.replace(/^refs\/heads\//, ''))}@${p.head.slice(0, 8)}`);
        printScopes(p.scopes);
      }
      console.log(zh ? '* 默认    - 不匹配当前分支或提交' : '* Default    - Branch or commit mismatch');
      const example = points.find(p => p.available);
      if (!example) console.log(zh ? '当前没有匹配项 → handoff save' : 'No match. → handoff save');
      else console.log(`${zh ? '指定对比' : 'Compare'}: handoff diff ${example.shortId}`);
    } else if (command === 'check') {
      const review = await check(cwd, arg, !values.json);
      if (!review.report.ok) process.exitCode = 1;
      console.log(values.json ? JSON.stringify(review.report) : formatCheck(review));
    } else if (command === 'diff') {
      const d = await diff(cwd, arg);
      if (values.json) return console.log(JSON.stringify(d));
      console.log(`${zh ? '检查点' : 'Checkpoint'}  ${d.shortId}  ${display(d.label)}`);
      if (d.overlapPaths.length) {
        console.log(`${zh ? '交接前已有改动，之后又变化' : 'Changed before and after handoff'}: ${d.overlapPaths.length}`);
        for (const path of d.overlapPaths) console.log(`  ! ${display(path)}`);
      }
      for (const [title, changes] of [[zh ? '暂存区' : 'Staged', d.staged], [zh ? '工作区' : 'Working', d.working]] as const) {
        console.log(`${title}: ${changes.length}`);
        for (const c of changes) console.log(`  ${c.status} ${display(c.path)}`);
      }
      for (const path of d.addedUntracked) console.log(`  + ${zh ? '未跟踪' : 'Untracked'}: ${display(path)}`);
      for (const path of d.removedUntracked) console.log(`  - ${zh ? '移出未跟踪列表' : 'No longer untracked'}: ${display(path)}`);
    } else if (command === 'doctor') {
      const report = await doctor(cwd);
      if (!report.ok) process.exitCode = 2;
      if (values.json) return console.log(JSON.stringify(report));
      for (const c of report.checks) console.log(`${c.ok ? '[OK]' : '[!]'} ${diagnostic(c, lang)}`);
    } else throw new Error('Unknown command. See handoff --help.');
  } catch (e) {
    const message = e instanceof Error && !('path' in e) ? e.message : 'Cannot access local checkpoint storage.';
    const end = args.indexOf('--');
    if ((end === -1 ? args : args.slice(0, end)).includes('--json')) {
      console.error(JSON.stringify({ error: message }));
    } else {
      let detail = errorText(message, lang);
      if (zh && e instanceof Error && 'code' in e) {
        if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') detail = '未知选项，请查看 handoff --help。';
        if (e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
          detail = message.includes('--scope') ? '--scope 需要一个仓库相对路径。' : '选项值无效，请查看 handoff --help。';
        }
      }
      console.error(`${zh ? '错误' : 'Error'}: ${display(detail)}`);
    }
    process.exitCode = 2;
  }
}
