import { emitKeypressEvents, type Key } from 'node:readline';
import { doctor } from '../core/doctor.js';

const { stdin, stdout } = process;

async function choose(): Promise<'guide' | 'doctor' | 'exit'> {
  const wasRaw = stdin.isRaw;
  emitKeypressEvents(stdin);
  try {
    stdin.setRawMode(true);
    return await new Promise(resolve => {
      function finish(choice: 'guide' | 'doctor' | 'exit') {
        stdin.off('keypress', onKey);
        stdin.off('end', onEnd);
        resolve(choice);
      }
      function onEnd() { finish('exit'); }
      function onKey(_char: string, key: Key) {
        if (key.ctrl && key.name === 'c') {
          process.exitCode = 130;
          return finish('exit');
        }
        if (key.ctrl && key.name === 'd') return finish('exit');
        if (key.name === '1' || key.name === 'return') return finish('guide');
        if (key.name === '2') return finish('doctor');
        if (key.name === 'q' || key.name === 'escape') finish('exit');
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

/** Explicit, local onboarding. Never prompt in a pipeline or run a save for the user. */
export async function welcome(cwd: string): Promise<void> {
  const interactive = stdin.isTTY && stdout.isTTY && process.env.TERM !== 'dumb' && !process.env.CI;
  const accent = (text: string) => interactive && process.env.NO_COLOR === undefined
    ? `\x1b[1;36m${text}\x1b[0m` : text;
  console.log(`\n  ${accent('●───◆  Git Handoff')}   代码交接 / Before & after\n`);
  console.log(`  ${accent('handoff save ')}  开工前保存  ·  Save a checkpoint`);
  console.log(`  ${accent('handoff diff ')}  查看变化    ·  Compare files`);
  console.log(`  ${accent('handoff check')}  复核改动    ·  Flag changes for review\n`);
  if (process.env.npm_lifecycle_event === 'welcome') {
    console.log('  源码运行 / From source: node dist/bin/cli.js --help\n');
  }
  if (!interactive) return;
  console.log('  [1] 快速上手 / Guide    [2] 只读自检 / Doctor    [Q] 退出 / Exit');
  const choice = await choose();
  if (choice === 'guide') {
    console.log('\n  在已有提交的 Git 仓库里 / In a Git repo with a commit:');
    console.log('    handoff save "before-edit"');
    console.log('    # 编辑文件，暂不提交 / Edit files without committing');
    console.log('    handoff diff');
    console.log('    handoff check\n');
    console.log('  默认对比最近匹配项 / Latest match by default.  handoff list');
    console.log('  未跟踪文件只记路径 / Untracked: names only, not contents.');
  } else if (choice === 'doctor') {
    const report = await doctor(cwd);
    if (!report.ok) process.exitCode = 2;
    for (const c of report.checks) console.log(`  ${c.ok ? '[OK]' : '[!]'} ${c.name}: ${c.message}`);
  }
}
