import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));

test('welcome gives plain, read-only guidance without waiting for piped stdin', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff welcome '));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|NO_COLOR|FORCE_COLOR)/i.test(key)));
  env.GIT_CEILING_DIRECTORIES = tmpdir();
  const child = spawn(process.execPath, [cli, 'welcome'], { cwd, env, timeout: 5000, stdio: 'pipe' });
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', data => { out += data; });
  child.stderr.setEncoding('utf8').on('data', data => { err += data; });
  // Intentionally leave stdin open. A prompt would block until the timeout.
  const [code, signal] = await once(child, 'close');
  assert.equal(signal, null);
  assert.equal(code, 0, err);
  assert.equal(err, '');
  assert.match(out, /Git Handoff/);
  for (const command of ['save', 'diff', 'check']) assert.ok(out.includes(`handoff ${command}`));
  assert.doesNotMatch(out, /\x1b|\[1\]|\[2\]/);
  assert.deepEqual(readdirSync(cwd), []);
});

test('interactive guide handles Q, Ctrl-C and quick start, restoring input mode without colors under NO_COLOR', async () => {
  // Simulate a key on a pipe in an isolated child rather than requiring a real terminal in CI.
  const moduleUrl = new URL('../dist/src/commands/welcome.js', import.meta.url).href;
  const program = `
    import { welcome } from ${JSON.stringify(moduleUrl)};
    const { stdin, stdout } = process;
    Object.assign(stdin, { isTTY: true, isRaw: false, setRawMode(value) { this.isRaw = value; } });
    stdout.isTTY = true;
    const pending = welcome(process.cwd());
    stdin.emit('data', Buffer.from([Number(process.argv[1]), 113]));
    await pending;
    if (stdin.isRaw) throw Error('raw mode left enabled');
  `;
  for (const [key, expected] of [[113, 0], [3, 130], [49, 0]]) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', program, String(key)], {
      env: { ...process.env, CI: '', NO_COLOR: '1', TERM: 'xterm' }, timeout: 5000, stdio: 'pipe',
    });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', data => { out += data; });
    child.stderr.setEncoding('utf8').on('data', data => { err += data; });
    const [code] = await once(child, 'close');
    assert.equal(code, expected, err);
    assert.match(out, /\[Q\]/);
    assert.doesNotMatch(out, /\x1b\[[0-9;]*m/);
    assert.equal(out.includes('before-edit'), key === 49);
  }
});
