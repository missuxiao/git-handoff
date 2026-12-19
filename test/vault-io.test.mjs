import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packBlob, publishFile, readBytes, readCopy, storeBytes, unpackBlob } from '../dist/src/core/vault-io.js';

function fixture(t) {
  const folder = fs.mkdtempSync(join(tmpdir(), 'vault io '));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }));
  return folder;
}

// Limit each simulated fault to this synchronous operation.
function fault(method, replacement, run) {
  const original = fs[method];
  try {
    fs[method] = replacement(original);
    syncBuiltinESMExports();
    run();
  } finally {
    fs[method] = original;
    syncBuiltinESMExports();
  }
}

test('vault publishes once, permits identical retries and never replaces existing bytes', t => {
  const folder = fixture(t);
  const data = Buffer.alloc(131073, 0xab);
  assert.equal(storeBytes(folder, 'a.blob', data), true);
  assert.equal(storeBytes(folder, 'a.blob', data), false);
  assert.throws(() => storeBytes(folder, 'a.blob', Buffer.from('other')));
  assert.throws(() => readBytes(folder, 'a.blob', data.length - 1));
  assert.deepEqual(readBytes(folder, 'a.blob', data.length), data);
  assert.deepEqual(fs.readdirSync(folder), ['a.blob']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(join(folder, 'a.blob')).mode & 0o077, 0);
  assert.equal(storeBytes(folder, 'empty', Buffer.alloc(0)), true);
  assert.equal(readBytes(folder, 'empty', 0).length, 0);
});

test('vault refuses non-local names, pending files, directories and unrelated links', t => {
  const folder = fixture(t);
  const data = Buffer.from('untouched');
  const pending = '.pending-' + 'a'.repeat(32);
  fs.writeFileSync(join(folder, pending), data);
  fs.mkdirSync(join(folder, 'dir'));
  fs.writeFileSync(join(folder, 'dir', 'file'), data);
  fs.linkSync(join(folder, 'dir', 'file'), join(folder, 'alias'));
  fs.symlinkSync(join(folder, 'dir'), join(folder, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const name of ['', '.', '..', './dir', 'a/b', 'a\\b', 'x:ads', 'NUL', 'COM1.txt', 'tail.', 'a\n',
    pending, 'dir', 'alias', 'link']) {
    assert.throws(() => storeBytes(folder, name, data), /Cannot safely publish backup file/);
    assert.throws(() => readBytes(folder, name, 99), /Cannot safely read backup file/);
  }
  assert.throws(() => readBytes(join(folder, 'link'), 'file', 99));
  assert.throws(() => storeBytes(join(folder, 'link'), 'new', data));
  assert.deepEqual(fs.readdirSync(join(folder, 'dir')), ['file']);
  assert.deepEqual(fs.readFileSync(join(folder, 'alias')), data);
  assert.deepEqual(fs.readFileSync(join(folder, pending)), data);
});

test('failed sync, bad readback and a competing publisher cannot overwrite a backup', t => {
  const folder = fixture(t);
  const data = Buffer.from('expected');
  const publish = () => storeBytes(folder, 'key', data);
  const denied = () => assert.throws(publish, /Cannot safely publish backup file/);
  fault('fsyncSync', () => () => { throw new Error('no space'); }, denied);
  fault('readSync', read => (fd, buf, ...args) => {
    const n = read(fd, buf, ...args);
    buf[0] ^= 1;
    return n;
  }, denied);
  fault('linkSync', () => () => { throw new Error('hard links unavailable'); }, denied);
  assert.equal(fs.existsSync(join(folder, 'key')), false);
  fault('linkSync', link => (from, to) => {
    fs.writeFileSync(to, 'other writer', { flag: 'wx' });
    link(from, to);
  }, denied);
  assert.equal(fs.readFileSync(join(folder, 'key'), 'utf8'), 'other writer');
});

test('interrupted publication leaves either no final name or a complete, reusable object', t => {
  const moduleUrl = new URL('../dist/src/core/vault-io.js', import.meta.url).href;
  for (const afterLink of [false, true]) {
    const folder = fixture(t);
    const code = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { storeBytes } from ${JSON.stringify(moduleUrl)};
      const link = fs.linkSync;
      fs.linkSync = (...args) => {
        if (${afterLink}) link(...args);
        process.exit(77);
      };
      syncBuiltinESMExports();
      storeBytes(process.argv[1], 'key', Buffer.from('payload'));
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code, folder], { encoding: 'utf8' });
    assert.equal(child.status, 77, child.stderr);
    assert.equal(fs.existsSync(join(folder, 'key')), afterLink);
    assert.equal(storeBytes(folder, 'key', Buffer.from('payload')), !afterLink);
    assert.equal(readBytes(folder, 'key', 7).toString(), 'payload');
  }
});

test('vault compression is bounded, lossless and rejects truncated or trailing data', () => {
  for (const data of [Buffer.alloc(0), Buffer.from([0, 255, 128]), Buffer.alloc(1024 * 1024, 42)]) {
    const packed = packBlob(data);
    assert.deepEqual(unpackBlob(packed, data.length), data);
    if (data.length > 1024) assert.ok(packed.length < data.length);
    for (const bytes of [-1, 0.5, data.length + 1, data.length - 1, 32 * 1024 * 1024 + 1]) {
      assert.throws(() => unpackBlob(packed, bytes));
    }
    assert.throws(() => unpackBlob(packed.subarray(0, -1), data.length));
    assert.throws(() => unpackBlob(Buffer.concat([packed, Buffer.from('!')]), data.length));
  }
});

test('retries reuse a concurrent identical backup, never a same-name exported file', t => {
  const folder = fixture(t);
  const data = Buffer.from('expected');
  const race = run => fault('linkSync', link => (from, to) => {
    fs.writeFileSync(to, data, { flag: 'wx' });
    link(from, to);
  }, run);
  race(() => assert.equal(storeBytes(folder, 'object', data), false));
  assert.deepEqual(fs.readdirSync(folder), ['object']);
  const name = '草稿 %s.txt';
  let checked = false;
  const publish = () => publishFile(folder, name, data, () => { checked = true; });
  race(() => assert.throws(publish));
  assert.equal(checked, true);
  assert.throws(publish);
  assert.deepEqual(fs.readFileSync(join(folder, name)), data);
});

test('file publication requires revalidation, verified bytes and an absent, portable name', t => {
  const folder = fixture(t);
  const data = Buffer.from('payload');
  const name = '副本 %s.bin';
  const path = join(folder, name);
  const publish = () => publishFile(folder, name, data, () => {});
  const denied = () => {
    assert.throws(publish, /Cannot safely publish file/);
    assert.equal(fs.existsSync(path), false);
  };
  fault('writeFileSync', write => (fd, input) => {
    write(fd, input.subarray(0, 1));
    throw new Error('interrupted');
  }, denied);
  fault('readSync', () => () => 0, denied);
  assert.throws(() => publishFile(folder, name, data, () => { throw new Error('changed'); }));
  assert.equal(fs.existsSync(path), false);
  for (const bad of ['../file', 'x:y', '.git', 'CON', 'dir/file', 'x\\y', 'file.']) {
    assert.throws(() => publishFile(folder, bad, data, () => {}));
  }
  publish();
  assert.deepEqual(fs.readFileSync(path), data);
  assert.throws(publish);
});

test('a reader tolerates the publisher dropping its staging name between stat and read', t => {
  const folder = fixture(t);
  const path = join(folder, 'key');
  const temp = join(folder, '.pending-' + '3'.repeat(32));
  fs.writeFileSync(temp, 'payload');
  fs.linkSync(temp, path);
  fault('readdirSync', read => (...args) => {
    fs.unlinkSync(temp);
    return read(...args);
  }, () => assert.equal(readBytes(folder, 'key', 7).toString(), 'payload'));
});

test('a changed staging file is not published after the final directory check', t => {
  const folder = fixture(t);
  let changed = false;
  assert.throws(() => publishFile(folder, 'result', Buffer.from('one'), () => {
    const [staging] = fs.readdirSync(folder);
    if (!staging || !fs.statSync(join(folder, staging)).size) return;
    fs.writeFileSync(join(folder, staging), 'two');
    fs.utimesSync(join(folder, staging), 1000, 1000);
    changed = true;
  }));
  assert.equal(changed, true);
  assert.equal(fs.existsSync(join(folder, 'result')), false);
});

test('a pending-looking export name never grants a hard-link exception to user data', t => {
  const folder = fixture(t);
  const name = '.pending-' + 'a'.repeat(32);
  const data = Buffer.from('draft');
  fs.writeFileSync(join(folder, name), data);
  assert.deepEqual(readCopy(folder, name, 5), data);
  fs.linkSync(join(folder, name), join(folder, 'other'));
  for (const path of [name, 'other']) assert.throws(() => readCopy(folder, path, 5));
});

test('a rejected destination must not receive even a temporary copy of the payload', t => {
  const folder = fixture(t);
  const stale = () => { throw new Error('directory changed'); };
  assert.throws(() => publishFile(folder, 'export', Buffer.from('private'), stale));
  assert.deepEqual(fs.readdirSync(folder), []);
  let opened = false;
  fault('openSync', open => (...args) => {
    const fd = open(...args);
    if (args[1] === 'wx+') opened = true;
    return fd;
  }, () => assert.throws(() => publishFile(folder, 'export', Buffer.from('private'), () => {
    if (opened) stale();
  })));
  assert.ok(opened);
  for (const temp of fs.readdirSync(folder)) assert.equal(fs.statSync(join(folder, temp)).size, 0);
});
