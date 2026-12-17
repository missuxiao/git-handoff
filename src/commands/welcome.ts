import { on } from 'node:events';
import { emitKeypressEvents, type Key } from 'node:readline';
import { doctor } from '../core/doctor.js';
import { renderBanner } from './banner.js';

const { stdin, stdout } = process;
const commands = ['handoff save', 'handoff diff', 'handoff check'];
const copy = {
  zh: {
    title: '交接前后，哪些文件变了？', items: ['快速上手', '只读自检', '读懂预览'],
    keys: '↑ ↓ 选择   Enter 打开   [L] EN   [Q] 退出',
    back: 'Enter 返回菜单   [1–3] 切换   [L] EN   [Q] 退出',
    guide: ['在已有提交的仓库里，交接前先保存：', '编辑文件后，先别提交，查看变化：',
      'check 只提醒，不锁文件。未跟踪文件只记路径。'],
    preview: ['拟还原已跟踪的版本', '拟重建已删除的文件', '仅移出暂存区，保留工作文件', '需要复核，例如原路径已被占用',
      '仅预览，不写入。未跟踪文件的内容无法恢复。'],
  },
  en: {
    title: 'What changed since handoff?', items: ['Quick start', 'Repository check', 'Rollback preview'],
    keys: '↑ ↓ Select   Enter Open   [L] 中文   [Q] Quit',
    back: 'Enter Menu   [1–3] Switch   [L] 中文   [Q] Quit',
    guide: ['In a repo with a commit, save before handing off:', 'After editing, compare before committing:',
      'Checks never lock files. Untracked files: names only.'],
    preview: ['Restore the tracked version', 'Recreate a missing file', 'Unstage only, keeping the working file',
      'Review first, e.g. a path is occupied', 'Preview only. No writes or untracked content backups.'],
  },
};

/** A single input stream keeps fast key sequences intact across asynchronous checks. */
export async function welcome(cwd: string): Promise<void> {
  const columns = stdout.columns || 80;
  const interactive = columns >= 26 && (!stdout.rows || stdout.rows >= 5) && stdin.isTTY && stdout.isTTY &&
    process.env.TERM !== 'dumb' && !process.env.CI;
  const color = interactive && process.env.NO_COLOR === undefined;
  const compact = !interactive || (stdout.rows && stdout.rows < 19);
  console.log(renderBanner(compact ? Math.min(columns, 40) : columns, color));
  const envLocale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG;
  const locale = envLocale && !/^(C|POSIX)(\.|$)/i.test(envLocale) ? envLocale : Intl.DateTimeFormat().resolvedOptions().locale;
  let lang: keyof typeof copy = /^zh(?:[-_.]|$)/i.test(locale) ? 'zh' : 'en';
  const accent = (s: string) => color ? `\x1b[38;2;103;214;241m${s}\x1b[0m` : s;
  if (!interactive) {
    console.log(copy[lang].title);
    for (const command of commands) console.log(`  ${command}`);
    return;
  }
  let selected = 0;
  let detail = false;
  let report: Awaited<ReturnType<typeof doctor>> | undefined;
  const entry = process.env.npm_lifecycle_event === 'welcome' ? 'node dist/bin/cli.js' : 'handoff';
  let previousLines = 0;
  function paint() {
    const { title, keys, items, guide, preview, back } = copy[lang];
    const lines = [''];
    if (!detail) {
      if (columns >= 60) lines.push(`  ${title}`, `  ${commands.map(accent).join('    →    ')}`, '');
      lines.push(`  ${keys}`);
      for (const [i, label] of items.entries()) {
        const line = `  ${i === selected ? '❯' : ' '} [${i + 1}]  ${label}`;
        lines.push(i === selected && color ? `\x1b[1;38;2;99;237;187m${line}\x1b[0m` : line);
      }
    } else {
      lines.push(`  ${accent(items[selected])}`, '');
      if (selected === 0) {
        lines.push(`  ${guide[0]}`, `    ${accent(`${entry} save "before-edit"`)}`, '',
          `  ${guide[1]}`, `    ${accent(`${entry} diff`)}`, `    ${accent(`${entry} check`)}`, '', `  ${guide[2]}`);
      } else if (selected === 1 && report) {
        for (const check of report.checks) lines.push(`  ${check.ok ? '[OK]' : '[!]'} ${diagnostic(check, lang)}`);
      } else {
        lines.push(`    ${accent(`${entry} rollback --dry-run`)}`, '');
        for (const [i, name] of ['restore', 'recreate', 'remove', 'blocked'].entries()) {
          lines.push(`  ${name.padEnd(10)}${preview[i]}`);
        }
        lines.push('', `  ${preview[4]}`);
      }
      lines.push('', `  ${back}`);
    }
    // Only erase our own panel. Never guess cursor offsets after wrapping or resizing.
    const width = stdout.columns || columns;
    if (previousLines && width === columns && previousLines < (stdout.rows || 24)) {
      stdout.write(`\x1b[${previousLines}A\x1b[J`);
    }
    console.log(lines.join('\n'));
    previousLines = lines.every(line => line.replace(/\x1b\[[0-9;]*m/g, '').replace(/[\u3000-\u9fff\uff00-\uffef]/g, 'xx').length < width)
      ? lines.length : 0;
  }
  const wasRaw = stdin.isRaw;
  emitKeypressEvents(stdin);
  const keys = on(stdin, 'keypress', { close: ['end', 'close'] });
  try {
    stdin.setRawMode(true);
    paint();
    stdin.resume();
    for await (const event of keys) {
      const key: Key = event[1];
      if (key.ctrl && key.name === 'c') { process.exitCode = 130; break; }
      if ((key.ctrl && key.name === 'd') || key.name === 'q') break;
      const enter = key.name === 'return' || key.name === 'enter';
      if (key.name === 'escape' || (detail && enter)) {
        if (!detail) break;
        detail = false;
        paint();
      } else if (key.name === 'l' && !key.ctrl) {
        lang = lang === 'zh' ? 'en' : 'zh';
        paint();
      } else if (key.name === 'up' || key.name === 'down') {
        selected = (selected + (key.name === 'down' ? 1 : 2)) % 3;
        detail = false;
        paint();
      } else if (enter || (key.name && /^[123]$/.test(key.name))) {
        if (!enter) selected = Number(key.name) - 1;
        detail = true;
        if (selected === 1) {
          report = await doctor(cwd);
          process.exitCode = report.ok ? 0 : 2;
        }
        paint();
      }
    }
  } finally {
    await keys.return?.();
    stdin.setRawMode(wasRaw);
    stdin.pause();
  }
}

function diagnostic(check: Awaited<ReturnType<typeof doctor>>['checks'][number], lang: keyof typeof copy) {
  const [zh, en] = check.message.split(' / ');
  if (lang === 'en') return en ?? zh;
  if (check.name === 'repository' && !check.ok) {
    return repositoryErrors.get(en) ?? '请检查 Git 安装、权限和仓库状态。';
  }
  return check.name === 'checkpoints' && check.ok ? `${zh}：${en.match(/\d+$/)?.[0]}` : zh;
}

const repositoryErrors = new Map([
  ['Cannot open Git working tree. Check Git installation and repository.', '无法打开 Git 工作区，请检查 Git 安装和当前目录。'],
  ['Cannot resolve HEAD. Make an initial commit first.', '请先完成仓库的首次提交。'],
  ['Detached HEAD is not supported. Switch to a branch.', '请先切换到普通分支。'],
  ['Git operation in progress. Finish it first.', '请先完成正在进行的 Git 操作。'],
  ['Sparse checkout is not supported.', '暂不支持稀疏检出。'],
  ['Unresolved merge conflict.', '请先解决合并冲突。'],
  ['Unsupported index flags or conflicts.', '暂存区有不支持的标记或冲突。'],
  ['Submodules are not supported.', '暂不支持子模块。'],
]);
