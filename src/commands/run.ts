import { withProgress } from './progress.js';
import { readFileSync } from 'node:fs';
import { rescueHelp, rescueOptions, runRescue } from './rescue.js';
import { formatCheck } from './check-report.js';
import { diagnostic, errorText } from './diagnostics.js';
import { display, language } from './text.js';
import { parseArgs } from 'node:util';
import { check } from '../core/check.js';
import { checkpointMenu, save } from '../core/checkpoint.js';
import { doctor } from '../core/doctor.js';
import { compare, diff, diffStats } from '../core/diff.js';
import { previewRollback } from '../core/rollback.js';
import { formatPreview } from './preview-report.js';
import { welcome } from './welcome.js';

function positiveInteger(value: string) {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

function help(zh: boolean) {
  return `Git Handoff · ${zh ? 'AI 编程前后对比' : 'Compare a Git handoff'}
  handoff welcome        ${zh ? '使用引导' : 'Quick start'}
  handoff save [label] [--scope path]...
                         ${zh ? '保存检查点' : 'Save a checkpoint'}
  --scope src/login      ${zh ? '可重复，路径相对仓库根目录' : 'Repeatable repo-relative path for check'}
  handoff list           ${zh ? '列出检查点和短编号' : 'List checkpoints and short IDs'}
  handoff diff [id]      ${zh ? '对比最近或指定检查点' : 'Compare file status'}
  handoff check [id]     ${zh ? '检查范围、受保护路径及数量' : 'Check scope, protected paths and count'}
${rescueHelp(zh)}
  handoff rollback [id] --dry-run
                         ${zh ? '仅预览，不改文件' : 'Preview only, no writes'}
  handoff --version      ${zh ? '显示版本' : 'Show installed version'}
  --lang zh|en           ${zh ? '本次命令的语言' : 'Language for this invocation'}
  list --current         ${zh ? '只列可用检查点' : 'Only usable checkpoints'}
  list --limit N         ${zh ? '只显示最近 N 条' : 'Show the newest N results'}
  list --search text     ${zh ? '按标签片段查找' : 'Find a label fragment'}
  diff --stat            ${zh ? '只看变更数量' : 'Show counts without paths'}
  diff --name-only       ${zh ? '列出不重复的路径' : 'List distinct paths'}
  check --max-files N    ${zh ? '本次路径数量上限' : 'File budget for this check'}
  check --quiet          ${zh ? '只返回退出码，保留错误' : 'Exit status and errors only'}
  handoff doctor         ${zh ? '只读自检' : 'Diagnose repository and checkpoints'}

--json  ${zh ? '机器可读输出' : 'Machine-readable output'}
${zh ? '退出码: 0 成功 · 1 需复核（check 或 coverage） · 2 错误' : 'Exit: 0 OK · 1 review needed (check or coverage) · 2 error'}
${zh ? '交互引导中按 Ctrl-C 退出时返回 130。' : 'Ctrl-C in the interactive guide exits with 130.'}
${zh ? '别名' : 'Aliases'}: git handoff, git-handoff
${zh ? '未跟踪文件只记录路径，不备份内容。' : 'Untracked: names only, not contents.'}`;
}

export async function run(args: string[]) {
  let lang = language();
  let zh = lang === 'zh';
  function printScopes(scopes?: string[]) {
    if (scopes) console.log(`  ${zh ? '任务范围' : 'Scope'}: ${scopes.map(display).join(', ')}`);
  }
  try {
    const { values, positionals, tokens } = parseArgs({ args, tokens: true, allowPositionals: true, options: {
      'version': { type: 'boolean' },
      'lang': { type: 'string' },
      'current': { type: 'boolean' },
      'limit': { type: 'string' },
      'search': { type: 'string' },
      'stat': { type: 'boolean' },
      'name-only': { type: 'boolean' },
      'max-files': { type: 'string' },
      'quiet': { type: 'boolean' },
      ...rescueOptions,
      scope: { type: 'string', multiple: true },
      'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.lang !== undefined) {
      if (values.lang !== 'zh' && values.lang !== 'en') {
        throw new Error(zh && !values.json ? '--lang 仅支持 zh 或 en。' : 'Use --lang zh or --lang en.');
      }
      lang = values.lang;
      zh = lang === 'zh';
    }
    const seen = new Set<string>();
    for (const token of tokens) {
      if (token.kind !== 'option' || !['current', 'limit', 'search', 'stat', 'name-only', 'quiet', 'max-files'].includes(token.name)) continue;
      if (seen.has(token.name)) throw new Error(zh && !values.json
        ? '--' + token.name + ' 只能指定一次。' : 'Specify --' + token.name + ' only once.');
      seen.add(token.name);
    }
    if ((values.current || values.limit !== undefined || values.search !== undefined) && (positionals[0] !== 'list' || values.vault)) {
      throw new Error(zh && !values.json ? '筛选仅适用于不带 --vault 的 list。' : 'Filters require list without --vault.');
    }
    if (values.quiet && (positionals[0] !== 'check' || values.help || values.version || values.json)) {
      throw new Error(zh && !values.json
        ? '--quiet 仅用于 check，不能与 --help、--version 或 --json 同用。'
        : 'Use --quiet with check and without --help, --version or --json.');
    }
    if (values.help) return console.log(help(zh));
    if (!args.length || (!positionals.length && Object.keys(values).length === 1 && values.lang)) {
      if (process.stdin.isTTY && process.stdout.isTTY) return await welcome(process.cwd(), lang);
      return console.log(help(zh));
    }
    const [command, arg] = positionals;
    if (values.scope && command !== 'save') throw new Error('--scope is only valid for save.');
    if (values['dry-run'] && command !== 'rollback') throw new Error('--dry-run is only valid for rollback.');
    if (positionals.length > 2 || (['list', 'doctor', 'welcome'].includes(command) && arg !== undefined)) {
      throw new Error('Too many arguments. See --help.');
    }
    if (values.version && (positionals.length || Object.keys(values).some(k => !['version', 'json', 'lang'].includes(k)))) {
      throw new Error(zh && !values.json ? '--version 需单独使用。' : 'Use --version without a command.');
    }
    if (values.limit !== undefined && (command !== 'list' || !positiveInteger(values.limit))) {
      throw new Error(zh && !values.json ? '请使用 list --limit 正整数。' : 'Use list --limit with a positive integer.');
    }
    if (values.search !== undefined && (command !== 'list' || !values.search.trim())) {
      throw new Error(zh && !values.json ? '请使用 list --search 标签片段。' : 'Use list --search with a nonempty label fragment.');
    }
    if (values.stat && command !== 'diff') {
      throw new Error(zh && !values.json ? '--stat 仅用于 diff。' : 'Use --stat with diff.');
    }
    if (values['name-only'] && (command !== 'diff' || values.stat)) {
      throw new Error(zh && !values.json ? '--name-only 仅用于 diff，不能与 --stat 同用。' : 'Use --name-only with diff and without --stat.');
    }
    const budget = values['max-files'];
    if (budget !== undefined && (command !== 'check' || !positiveInteger(budget))) {
      throw new Error(zh && !values.json
        ? '请使用 check --max-files 正整数，上限只能指定一次。'
        : 'Use check --max-files once with a positive integer.');
    }
    if (values.version) {
      const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
      return console.log(values.json ? JSON.stringify({ version }) : version);
    }
    const cwd = process.cwd();
    if (runRescue(command, arg, values, zh, !!values.json)) return;
    if (command === 'welcome') {
      if (values.json) return console.log(JSON.stringify({ name: 'Git Handoff', quickStart: ['handoff save', 'handoff diff', 'handoff check'] }));
      await welcome(cwd, lang);
    } else if (command === 'rollback') {
      if (!values['dry-run']) throw new Error('仅支持预览 / Preview only: handoff rollback [id] --dry-run');
      const plan = await previewRollback(cwd, arg);
      if (values.json) return console.log(JSON.stringify(plan));
      console.log(formatPreview(plan, lang));
    } else if (command === 'save') {
      const point = values.json ? await save(cwd, arg, values.scope) : await withProgress(
        zh ? ['检查仓库', '创建快照', '核对内容', '写入记录']
           : ['Checking', 'Git snapshot', 'Verifying', 'Publishing'],
        report => save(cwd, arg, values.scope, report)
      );
      if (values.json) return console.log(JSON.stringify(point));
      console.log(`${zh ? '已保存' : 'Saved'}  ${point.shortId}  ${display(point.label)}`);
      printScopes(point.scopes);
      console.log(`${zh ? '对比此处' : 'Compare'}: handoff diff ${point.shortId}`);
      if (point.untracked.length) {
        console.log(`${zh ? '未跟踪，仅记录路径，内容无法恢复，请另行备份' : 'Names only, not backed up. Untracked contents cannot be recovered; back them up separately'}: ${point.untracked.length}`);
        for (const path of point.untracked) console.log(`  ? ${display(path)}`);
      }
    } else if (command === 'list') {
      let points = checkpointMenu(cwd, values.json ? 'full' : 'summary');
      const hasHistory = points.length > 0;
      if (values.current) points = points.filter(p => p.available);
      const fragment = values.search;
      if (fragment) points = points.filter(p => p.label.includes(fragment));
      const total = points.length;
      if (values.limit) points = points.slice(0, Number(values.limit));
      if (values.json) return console.log(JSON.stringify(points));
      if (hasHistory && !points.length && fragment) {
        return console.log(zh ? '没有匹配的标签 → handoff list' : 'No matching labels → handoff list');
      }
      if (hasHistory && !points.length && values.current) {
        return console.log(zh ? '没有可用检查点 → handoff save' : 'No usable checkpoints → handoff save');
      }
      if (!points.length) return console.log(zh ? '暂无检查点 → handoff save' : 'No checkpoints. → handoff save');
      console.log(zh ? '  编号  标签 · 时间 (UTC) · 分支' : '  ID    Label · UTC · Branch');
      for (const p of points) {
        const marker = p.isDefault ? '*' : p.available ? ' ' : '-';
        console.log(`${marker} ${p.shortId}  ${display(p.label)}  ${p.createdAt}  ${display(p.branch.replace(/^refs\/heads\//, ''))}@${p.head.slice(0, 8)}`);
        printScopes(p.scopes);
      }
      console.log(zh ? '* 默认    - 不匹配当前分支或提交' : '* Default    - Branch or commit mismatch');
      console.log(zh ? '历史检查点仍可用编号另存文件：handoff recover' : 'Use handoff recover with an explicit ID to export older files.');
      if (points.length < total) console.log(zh ? `显示 ${points.length} / ${total} 条` : `Showing ${points.length} of ${total}`);
      const example = points.find(p => p.available);
      if (!example && (fragment || total > points.length)) {
        console.log(zh ? '查看可用项 → handoff list --current' : 'Find usable entries → handoff list --current');
      } else if (!example) console.log(zh ? '当前没有匹配项 → handoff save' : 'No match. → handoff save');
      else console.log(`${zh ? '指定对比' : 'Compare'}: handoff diff ${example.shortId}`);
    } else if (command === 'check') {
      const review = await check(cwd, arg, !values.json && !values.quiet, budget ? Number(budget) : undefined);
      if (!review.report.ok) process.exitCode = 1;
      if (values.quiet) return;
      console.log(values.json ? JSON.stringify(review.report) : formatCheck(review, lang));
    } else if (command === 'diff') {
      if (values['name-only']) {
        const paths = [...(await compare(cwd, arg)).paths].sort();
        if (values.json) return console.log(JSON.stringify(paths));
        for (const path of paths) console.log(display(path));
        return;
      }
      if (values.stat) {
        const counts = await diffStats(cwd, arg);
        if (values.json) return console.log(JSON.stringify(counts));
        const labels: Record<keyof typeof counts, string> = zh
          ? { files: '变更路径', staged: '暂存区', working: '工作区', addedUntracked: '新增未跟踪',
              removedUntracked: '移出未跟踪列表', overlaps: '交接前后均有变化' }
          : { files: 'Changed paths', staged: 'Staged', working: 'Working', addedUntracked: 'New untracked',
              removedUntracked: 'No longer untracked', overlaps: 'Overlaps' };
        for (const key of Object.keys(labels) as (keyof typeof counts)[]) console.log(labels[key] + ': ' + counts[key]);
        return;
      }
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
      // Parsing can fail before the validated language has been applied.
      if (e instanceof Error && 'code' in e && String(e.code).startsWith('ERR_PARSE_ARGS_')) {
        for (const [i, arg] of args.entries()) {
          if (arg === '--') break;
          const value = arg === '--lang' ? args[i + 1] : arg.startsWith('--lang=') ? arg.slice(7) : undefined;
          if (value === 'zh' || value === 'en') lang = value;
        }
        zh = lang === 'zh';
      }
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
