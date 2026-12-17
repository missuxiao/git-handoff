import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));
// Exercise the actual entry point. Send the key sequence only when the menu
// requests raw input, rather than racing the subprocess startup on CI.
const terminal = `
  import { pathToFileURL } from 'node:url';
  const { stdin, stdout } = process;
  Object.assign(stdout, { isTTY: true, columns: Number(process.env.TEST_WIDTH), rows: 28 });
  Object.assign(stdin, {
    isTTY: true, isRaw: false,
    setRawMode(raw) {
      this.isRaw = raw;
      if (raw) setImmediate(() => stdin.emit('data', Buffer.from(process.env.KEYS)));
      return this;
    },
  });
  await import(pathToFileURL(process.argv[1]).href);
  if (stdin.isRaw) throw Error('CLI left stdin in raw mode');
`;

async function run(t, args, keys, expected = 0, width = 80, locale = 'en_US.UTF-8') {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff first use '));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|NO_COLOR|FORCE_COLOR)/i.test(key)));
  Object.assign(env, { CI: '', npm_lifecycle_event: 'welcome', LC_ALL: locale, TERM: 'xterm-256color', GIT_CEILING_DIRECTORIES: tmpdir(),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, 'absent-config'), TEST_WIDTH: String(width), KEYS: keys ?? '' });
  const prefix = keys === undefined ? [] : ['--input-type=module', '-e', terminal];
  const child = spawn(process.execPath, [...prefix, cli, ...args], { cwd, env, timeout: 5000, stdio: 'pipe' });
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
  const [status, signal] = await once(child, 'close');
  assert.equal(signal, null);
  assert.equal(status, expected, out + err);
  assert.equal(err, '');
  assert.deepEqual(readdirSync(cwd), []);
  return out;
}

const down = '\x1b[B', up = '\x1b[A';
for (const [args, keys, choice] of [
  [[], down + up + '\r', 'guide'], [['welcome'], down + '\r', 'doctor'],
  [[], '1', 'guide'], [['welcome'], '2', 'doctor'], [[], 'Q', 'quit'], [[], '3', 'preview'], [[], up + '\r', 'preview'],
]) {
  test(`first use: handoff ${args.join(' ')} via ${JSON.stringify(keys)} selects ${choice}`, async t => {
    const out = await run(t, args, keys + 'q', choice === 'doctor' ? 2 : 0);
    const text = out.replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(text, /╭.*Git Handoff.*╮[\s\S]*█[\s\S]*╰─+╯/);
    assert.equal(text.includes('before-edit'), choice === 'guide');
    assert.equal(text.includes('Cannot open Git working tree'), choice === 'doctor');
    assert.equal(text.includes('rollback --dry-run'), choice === 'preview');
  });
}

test('noninteractive output stays plain and welcome --json never prompts, even with a TTY', async t => {
  for (const args of [[], ['welcome']]) {
    assert.doesNotMatch(await run(t, args), /[╭╰█\x1b]/);
  }
  const json = await run(t, ['welcome', '--json'], '');
  assert.doesNotMatch(json, /[╭╰█\x1b]/);
  assert.equal(JSON.parse(json).name, 'Git Handoff');
});

test('very narrow panes show a static guide without cursor movement', async t => {
  const out = await run(t, ['welcome'], down + 'q', 0, 18);
  assert.match(out, /handoff save/);
  assert.doesNotMatch(out, /\x1b|\[1\]/);
});

test('one session handles rapid navigation, including a failed check, without repeating the banner', async t => {
  const out = await run(t, ['welcome'], '123\r1q', 2, 80, 'zh_CN.UTF-8');
  assert.equal(out.match(/Git Handoff/g)?.length, 1);
  assert.equal(out.match(/before-edit/g)?.length, 2);
  assert.match(out, /node dist\/bin\/cli.js save/);
  assert.match(out, /无法打开 Git 工作区/);
  assert.match(out, /rollback --dry-run/);
  assert.doesNotMatch(out, /Quick start|Check this|untracked|Preview only|Check Git|restore|recreate|remove|blocked/i);
});

test('L switches the current page and menu without changing user settings', async t => {
  const out = await run(t, [], '1l\r3q');
  const last = out.split('\x1b[J').at(-1);
  assert.match(last, /读懂预览/);
  assert.doesNotMatch(last, /Quick start|What changed|Rollback preview/);
  assert.match(out, /Quick start[\s\S]*before-edit[\s\S]*快速上手[\s\S]*读懂预览/);
  assert.equal(out.match(/Git Handoff/g)?.length, 1);
});

test('Ctrl-C from a detail restores terminal mode', async t => {
  assert.match(await run(t, [], '1\x03', 130), /before-edit/);
});
