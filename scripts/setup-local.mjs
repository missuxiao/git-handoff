// Explicit contributor opt-in only. Never run from install or package lifecycle hooks.
import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
// Source archives have no local Git metadata. Never discover a parent repository.
if (!lstatSync(join(cwd, '.git'), { throwIfNoEntry: false })) {
  console.log('未检测到源码仓库，跳过本地设置 / No source checkout; skipping setup. Try npm run demo.');
  process.exit(0);
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true }).replace(/\n$/, '');
if (git('rev-parse', '--show-prefix') !== '') throw Error('Expected the source checkout root.');
const dir = join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'info');
const file = join(dir, 'exclude');
mkdirSync(dirname(file), { recursive: true });
if (!lstatSync(dir).isDirectory()) throw Error('Expected a regular Git info directory.');
const stat = lstatSync(file, { throwIfNoEntry: false });
if (stat && !stat.isFile()) throw Error('Expected a regular exclude file.');
const existing = stat ? readFileSync(file, 'utf8') : '';
const lines = new Set(existing.split(/\r?\n/));
const missing = ['/node_modules/', '/dist/', '/coverage/', '/*.tgz'].filter(line => !lines.has(line));
if (missing.length) appendFileSync(file, `\n${missing.join('\n')}\n`);
console.log(`Local Git exclusions added: ${missing.length}`);
