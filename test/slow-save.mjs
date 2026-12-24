import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Simulate a terminal in the fixture. Keep the hook and captured output inside
// .git so they cannot affect the untracked paths observed by save.
export function slowSave(cli, opts, args, { pipe = '', columns = 40, ci = '', term = 'xterm', unavailable = false } = {}) {
  const dir = join(opts.cwd, '.git');
  const hook = join(dir, 'terminal.cjs');
  const log = join(dir, 'progress.log');
  const marker = join(dir, 'progress.started');
  rmSync(marker, { force: true });
  writeFileSync(hook, `
    const fs = require('node:fs'), path = require('node:path');
    process.env.CI = '${ci}';
    process.env.TERM = '${term}';
    for (const stream of [process.stdin, process.stdout, process.stderr]) {
      Object.defineProperty(stream, 'isTTY', { value: stream !== process['${pipe}'] });
    }
    Object.defineProperty(process.stderr, 'columns', { value: ${columns} });
    const threads = require('node:worker_threads');
    threads.Worker = class extends threads.Worker {
      constructor(url, options) {
        if (String(url).endsWith('/progress-worker.js')) {
          fs.writeFileSync(path.join(__dirname, 'progress.started'), '1');
          if (${unavailable}) throw Error('unavailable');
        }
        super(url, options);
      }
    };
    const cp = require('node:child_process'), run = cp.execFileSync;
    cp.execFileSync = (cmd, args, options) => {
      if (args.includes('stash') && args.includes('create')) {
        const wait = new Int32Array(new SharedArrayBuffer(4));
        if (!${unavailable} && fs.existsSync(path.join(__dirname, 'progress.started'))) {
          // Keep Git blocked until the real worker has displayed this stage.
          const limit = performance.now() + 10000;
          while (!fs.readFileSync(path.join(__dirname, 'progress.log'), 'utf8').includes('2/4')) {
            if (performance.now() >= limit) throw Error('progress timeout');
            Atomics.wait(wait, 0, 0, 25);
          }
        } else {
          Atomics.wait(wait, 0, 0, 1200);
        }
        if (process.argv.includes('fail')) throw Error('private failure');
      }
      return run(cmd, args, options);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const fd = openSync(log, 'w');
  try {
    const result = spawnSync(process.execPath, ['--require', hook, cli, 'save', ...args], {
      ...opts, encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', fd],
    });
    if (result.error) throw result.error;
    return { ...result, stderr: readFileSync(log, 'utf8'), attempted: existsSync(marker) };
  } finally {
    closeSync(fd);
  }
}
