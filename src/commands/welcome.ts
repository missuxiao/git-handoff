import { emitKeypressEvents, type Key } from 'node:readline';
import { doctor } from '../core/doctor.js';
import { renderBanner } from './banner.js';

const { stdin, stdout } = process;
const choices = ['快速上手    Quick start', '只读自检    Check this repository', '读懂预览    Understand rollback'] as const;
const compactChoices = ['上手 / Guide', '自检 / Doctor', '预览 / Preview'];
const commands = ['handoff save', 'handoff diff', 'handoff check'];

async function choose(columns: number, color: boolean): Promise<number> {
  let selected = 0;
  const paint = (redraw = false) => {
    const rows = columns >= 48 ? choices : compactChoices;
    // The instructions above the menu stay put. Only redraw after an arrow key.
    if (redraw) stdout.write(`\x1b[${rows.length}A`);
    for (const [i, label] of rows.entries()) {
      const active = i === selected;
      const line = `  ${active ? '❯' : ' '} [${i + 1}]  ${label}`;
      console.log(active && color ? `\x1b[1;38;2;99;237;187m${line}\x1b[0m` : line);
    }
  };
  const wasRaw = stdin.isRaw;
  emitKeypressEvents(stdin);
  try {
    stdin.setRawMode(true);
    paint();
    return await new Promise(resolve => {
      function finish(choice = -1) {
        stdin.off('keypress', onKey);
        stdin.off('end', onEnd);
        resolve(choice);
      }
      function onEnd() { finish(); }
      function onKey(_char: string, key: Key) {
        if (key.ctrl && key.name === 'c') {
          process.exitCode = 130;
          return finish();
        }
        if ((key.ctrl && key.name === 'd') || key.name === 'q' || key.name === 'escape') return finish();
        if (key.name === 'up' || key.name === 'down') {
          selected = (selected + (key.name === 'down' ? 1 : -1) + choices.length) % choices.length;
          return paint(true);
        }
        if (key.name === 'return' || key.name === 'enter') return finish(selected);
        if (key.name && /^[123]$/.test(key.name)) finish(Number(key.name) - 1);
      }
      stdin.on('keypress', onKey);
      stdin.once('end', onEnd);
      stdin.resume();
    });
  } finally {
    stdin.setRawMode(wasRaw);
    stdin.pause();
  }
}

/** Never run a save on the user's behalf or wait for keys in a pipeline. */
export async function welcome(cwd: string): Promise<void> {
  const columns = stdout.columns || 80;
  const interactive = Boolean(columns >= 26 && (!stdout.rows || stdout.rows >= 5) && stdin.isTTY && stdout.isTTY && process.env.TERM !== 'dumb' && !process.env.CI);
  const color = interactive && process.env.NO_COLOR === undefined;
  const compact = !interactive || (stdout.rows && stdout.rows < 19);
  console.log(renderBanner(compact ? Math.min(columns, 40) : columns, color));
  const accent = (s: string) => color ? `\x1b[38;2;103;214;241m${s}\x1b[0m` : s;
  if (interactive && columns >= 60) {
    console.log('\n  交接前后，哪些文件变了？  /  What changed since handoff?');
    console.log(`  ${commands.map(accent).join('    →    ')}\n`);
  } else {
    console.log('  handoff save   保存 / Save\n  handoff diff   对比 / Diff\n  handoff check  复核 / Review');
  }
  if (!interactive) return;
  console.log(columns >= 52 ? '  ↑ ↓ 选择 / Select    Enter 确认    [Q] 退出 / Quit' : '  ↑ ↓  Enter  [Q] Quit');
  const choice = await choose(columns, color);
  if (choice < 0) return;
  console.log();
  if (choice === 0) {
    console.log('  在已有提交的 Git 仓库里 / In a Git repo with a commit:');
    console.log('    handoff save "before-edit"');
    console.log('    # 编辑文件，暂不提交 / Edit without committing');
    console.log('    handoff diff');
    console.log('    handoff check\n');
    console.log('  只提醒，不锁文件 / Flags changes, never locks files.');
    console.log('  未跟踪文件只记路径 / Untracked: names only.');
    if (process.env.npm_lifecycle_event === 'welcome') {
      console.log('  源码运行 / From source: node dist/bin/cli.js --help');
    }
  } else if (choice === 1) {
    const report = await doctor(cwd);
    if (!report.ok) process.exitCode = 2;
    for (const c of report.checks) console.log(`  ${c.ok ? '[OK]' : '[!]'} ${c.name}: ${c.message}`);
  } else {
    console.log('  handoff rollback --dry-run  ·  仅预览 / Preview only\n');
    console.log('  restore   拟还原已跟踪文件 / Restore tracked version');
    console.log('  recreate  拟重建已删除文件 / Recreate missing file');
    console.log('  remove    仅移出暂存区 / Unstage only, keep file');
    console.log('  blocked   如原路径被占用，先复核 / Review collision or risk');
    console.log('\n  没有写回，未跟踪内容无法恢复。 / No writes or untracked backups.');
  }
}
