import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, renameSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));

function fixture(t, initialize = true) {
  const cwd = mkdtempSync(join(tmpdir(), 'checkpoint cli '));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
  env.GIT_CEILING_DIRECTORIES = tmpdir();
  const opts = { cwd, env, encoding: 'utf8', stdio: 'pipe' };
  const git = (...args) => execFileSync('git', args, opts).trimEnd();
  const write = (file, data) => writeFileSync(join(cwd, file), data);
  const read = file => readFileSync(join(cwd, file), 'utf8');
  const run = (exit, ...args) => {
    const result = spawnSync(process.execPath, [cli, ...args, '--json'], opts);
    if (result.error) throw result.error;
    assert.equal(result.status, exit, `${args}: ${result.stderr} ${result.stdout}`);
    if (exit === 0) return JSON.parse(result.stdout);
    assert.ok((result.stderr + result.stdout).trim(), 'expected a diagnostic');
  };
  if (initialize) {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'core.autocrlf', 'false');
    write('a.txt', 'A');
    write('.gitignore', 'ignored.txt\n');
    git('add', '.');
    git('commit', '-qm', 'initial');
  }
  return { git, write, read, env, cwd, ok: (...args) => run(0, ...args), fail: (...args) => run(2, ...args) };
}

function assertDelta(result, { staged = [], working = [], added = [], removed = [] } = {}) {
  const paths = changes => changes.map(change => change.path).sort();
  assert.deepEqual(paths(result.staged), staged);
  assert.deepEqual(paths(result.working), working);
  assert.deepEqual(result.addedUntracked, added);
  assert.deepEqual(result.removedUntracked, removed);
}

test('CLI compares staged and working versions separately, preserving the original handoff', t => {
  const { git, write, read, ok } = fixture(t);
  write('a.txt', 'personal');
  git('stash', 'push', '-qm', 'personal');
  const stash = git('stash', 'list', '--format=%H');
  const head = git('rev-parse', 'HEAD');
  write('a.txt', 'B');
  git('add', 'a.txt');
  write('a.txt', 'C');
  write('draft.txt', 'private draft');
  write('ignored.txt', 'ignored');
  const saved = ok('save', '改按钮前');
  assert.ok(saved.id);
  assert.deepEqual(saved.untracked, ['draft.txt']);
  assert.equal(git('show', ':a.txt'), 'B');
  assert.equal(read('a.txt'), 'C');
  assertDelta(ok('diff'));

  write('a.txt', 'D');
  write('new.txt', 'new');
  assertDelta(ok('diff', saved.id), { working: ['a.txt'], added: ['new.txt'] });
  git('add', 'a.txt');
  assertDelta(ok('diff'), { staged: ['a.txt'], working: ['a.txt'], added: ['new.txt'] });
  write('a.txt', 'C');
  assertDelta(ok('diff'), { staged: ['a.txt'], added: ['new.txt'] });
  assert.equal(git('show', ':a.txt'), 'D');
  assert.equal(read('a.txt'), 'C');
  assert.equal(read('draft.txt'), 'private draft');
  assert.equal(read('ignored.txt'), 'ignored');
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('stash', 'list', '--format=%H'), stash);
});

test('CLI lists repeated labels newest first and compares against an explicit clean checkpoint', t => {
  const { git, ok, write } = fixture(t);
  const label = '修改 / ui';
  assert.deepEqual(ok('list'), []);
  const first = ok('save', label);
  const file = '-数据 1.bin';
  write(file, Buffer.from([0, 1, 2]));
  git('add', '--', file);
  const second = ok('save', label);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(ok('list').map(c => [c.id, c.label]), [[second.id, label], [first.id, label]]);
  assert.equal(ok('diff').id, second.id);
  assertDelta(ok('diff', first.id), { staged: [file], working: [file] });
});

test('CLI tracks only name changes for untracked files, without backing up their contents', t => {
  const { git, write, ok } = fixture(t);
  write('draft.txt', 'not tracked');
  const saved = ok('save');
  assert.deepEqual(saved.untracked, ['draft.txt']);
  assert.equal(git('ls-tree', '--name-only', saved.oid, '--', 'draft.txt'), '');
  write('draft.txt', 'still not tracked');
  assertDelta(ok('diff'));
  git('add', 'draft.txt');
  assertDelta(ok('diff'), { staged: ['draft.txt'], working: ['draft.txt'], removed: ['draft.txt'] });
});

test('CLI rejects missing or invalid checkpoint IDs and branch or HEAD mismatches', t => {
  const { git, ok, fail } = fixture(t);
  fail('diff');
  const { id } = ok('save');
  fail('diff', '../HEAD');
  git('switch', '-qc', 'other');
  fail('diff', id);
  git('switch', '-q', 'main');
  git('commit', '-qm', 'next', '--allow-empty');
  fail('diff', id);
  fail('diff');
});

test('CLI reports errors outside a repository and before the initial commit', t => {
  const { git, fail } = fixture(t, false);
  fail('save');
  git('init', '-q', '-b', 'main');
  fail('save');
});

test('CLI refuses a missing checkpoint reference instead of silently falling back', t => {
  const { git, ok, fail } = fixture(t);
  ok('save', 'older');
  const { id } = ok('save', 'latest');
  const ref = git('for-each-ref', '--format=%(refname)').split(/\r?\n/).find(name => name.endsWith(`/${id}`));
  assert.ok(ref, 'expected a dedicated checkpoint reference');
  git('update-ref', '-d', ref);
  fail('list');
  fail('diff');
  const before = git('for-each-ref', 'refs/git-handoff/');
  fail('save', 'must not create an unusable checkpoint');
  assert.equal(git('for-each-ref', 'refs/git-handoff/'), before);
});

test('CLI exposes both sides of a rename and keeps a CRLF file intact', t => {
  const { git, write, read, ok } = fixture(t);
  write('a.txt', 'first\r\nsecond\r\n');
  git('add', 'a.txt');
  ok('save');
  const destination = '新 名.txt';
  git('mv', 'a.txt', destination);
  const delta = ok('diff');
  for (const changes of [delta.staged, delta.working]) {
    assert.deepEqual(Object.fromEntries(changes.map(c => [c.path, c.status])), { 'a.txt': 'D', [destination]: 'A' });
  }
  assert.equal(read(destination), 'first\r\nsecond\r\n');
});

test('CLI rejects unsupported index flags, submodules and detached HEAD', t => {
  const { git, fail } = fixture(t);
  git('update-index', '--assume-unchanged', 'a.txt');
  fail('save');
  git('update-index', '--no-assume-unchanged', 'a.txt');
  git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD')},module`);
  fail('save');
  git('update-index', '--force-remove', 'module');
  git('switch', '-q', '--detach', 'HEAD');
  fail('save');
});

test('two linked worktrees keep separate checkpoints and never use each other’s IDs', t => {
  const { git, ok, fail, write, read, env } = fixture(t);
  const other = mkdtempSync(join(tmpdir(), 'handoff-other-'));
  t.after(() => rmSync(other, { recursive: true, force: true, maxRetries: 3 }));
  git('worktree', 'add', '-qb', 'feature', other);
  const first = ok('save', 'main');
  write('a.txt', 'main edits');
  const second = execFileSync(process.execPath, [cli, 'save', 'feature', '--json'], {
    cwd: other, env, encoding: 'utf8',
  });
  const feature = JSON.parse(second);
  assert.notEqual(feature.id, first.id);
  assert.deepEqual(ok('list').map(item => item.id), [first.id]);
  fail('diff', feature.id);
  assertDelta(ok('diff'), { working: ['a.txt'] });
  assert.equal(read('a.txt'), 'main edits');
  assert.equal(readFileSync(join(other, 'a.txt'), 'utf8'), 'A');
});

test('an occupied save lock refuses a second save and preserves the first writer', t => {
  const { ok, fail, write, read } = fixture(t);
  const first = ok('save');
  write('.git/git-handoff/save.lock', 'other');
  fail('save');
  assert.equal(read('.git/git-handoff/save.lock'), 'other');
  assert.deepEqual(ok('list').map(x => x.id), [first.id]);
});

test('CLI exposes a usable short ID and retains the full ID for automation', t => {
  const { ok } = fixture(t);
  const saved = ok('save', 'label');
  const [point] = ok('list');
  assert.match(point.shortId, /^[a-f0-9]{4}$/);
  assert.equal(saved.shortId, point.shortId);
  assert.equal(ok('diff', point.shortId).id, saved.id);
});

test('human output teaches the exact comparison command and marks the applicable default', t => {
  const { cwd, env, git } = fixture(t);
  const text = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' });
  assert.match(text('list'), /handoff save/);
  const saved = text('save', '改按钮前');
  const id = saved.match(/handoff diff ([0-9a-f]{4,16})\b/)?.[1];
  assert.ok(id, saved);
  assert.match(text('list'), new RegExp(`\\* ${id} .*改按钮前`));
  assert.match(text('diff'), new RegExp(`${id} .*改按钮前`));
  assert.match(text('check', id), new RegExp(`${id} .*改按钮前`));
  git('switch', '-qc', 'other');
  assert.doesNotMatch(text('list'), new RegExp(`\\* ${id} `));
});

test('diff highlights only paths changed both before and after handoff, once per path', t => {
  const { git, write, ok, cwd, env } = fixture(t);
  const path = '-草稿 1.txt';
  write(path, 'first draft');
  write('untouched.txt', 'draft');
  git('add', '--', path, 'untouched.txt');
  write('a.txt', 'B');
  git('add', 'a.txt');
  write('a.txt', 'A'); // Working file matches HEAD, but the index has a draft.
  write('notes.txt', 'untracked');
  const point = ok('save');
  assert.deepEqual(ok('diff').overlapPaths, []);
  write(path, 'edit');
  git('add', '--', path);
  write(path, 'more edits');
  write('a.txt', 'C');
  write('notes.txt', 'not captured');
  write('new.txt', 'new');
  const before = git('status', '--porcelain=v1', '-z');
  const report = ok('diff', point.shortId);
  assert.deepEqual(report.overlapPaths, [path, 'a.txt']);
  const text = execFileSync(process.execPath, [cli, 'diff', point.shortId], { cwd, env: { ...env, LC_ALL: 'zh_CN.UTF-8' }, encoding: 'utf8' });
  assert.match(text.split('暂存区:')[0], /交接前已有改动[\s\S]*-草稿 1.txt[\s\S]*a.txt/);
  assert.equal(git('status', '--porcelain=v1', '-z'), before);
  assert.equal(git('show', ':a.txt'), 'B');
});

test('overlap uses the selected checkpoint and includes working-only drafts, not clean baselines', t => {
  const { write, ok } = fixture(t);
  const clean = ok('save');
  write('a.txt', 'draft');
  const dirty = ok('save');
  assert.deepEqual(ok('diff', clean.id).overlapPaths, []);
  write('a.txt', 'A');
  assert.deepEqual(ok('diff', dirty.id).overlapPaths, ['a.txt']);
  assert.deepEqual(ok('diff', clean.id).overlapPaths, []);
});

test('a corrupt task scope cannot silently disable review or create a new checkpoint', t => {
  const { git, ok, fail, cwd } = fixture(t);
  const original = ok('save', 'legacy');
  const file = join(cwd, '.git', 'git-handoff', `${original.id}.json`);
  const record = JSON.parse(readFileSync(file, 'utf8'));
  const refs = () => git('for-each-ref', 'refs/git-handoff');
  const before = refs();
  for (const bad of [{ version: 1, scopes: ['src'] }, { version: 2 }, { version: 2, scopes: [] },
    { version: 2, scopes: ['src/../other'] }, { version: 2, scopes: [false] }]) {
    writeFileSync(file, JSON.stringify({ ...record, ...bad }));
    fail('check');
  }
  fail('save');
  assert.equal(refs(), before);
});

test('human output follows locale without translating data or JSON', t => {
  const { cwd, env, write } = fixture(t);
  const run = (locale, exit, ...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd, env: { ...env, LC_ALL: locale, LANG: 'zh_CN.UTF-8' }, encoding: 'utf8',
    });
    assert.equal(result.status, exit, result.stderr);
    return result.stdout + result.stderr;
  };
  const zh = (...args) => run('zh_CN.UTF-8', 0, ...args);
  const en = (...args) => run('en_US.UTF-8', 0, ...args);
  assert.match(zh('--help'), /保存检查点/);
  assert.doesNotMatch(zh('--help'), /Quick start|Untracked|Save a checkpoint/);
  assert.doesNotMatch(en('--help'), /\p{Script=Han}/u);
  assert.match(run('zh', 2, 'save', '--scope'), /--scope.*路径/);
  assert.match(run('zh', 2, '--hepl'), /未知选项/);
  assert.match(run('zh', 2, 'diff'), /没有匹配/);
  assert.match(run('zh', 2, 'save', '--scope', '../bad'), /相对路径/);
  assert.match(run('zh', 2, 'rollback'), /仅支持预览/);
  assert.doesNotMatch(run('en', 2, 'rollback'), /\p{Script=Han}/u);
  assert.equal(run('zh', 2, 'rollback', '--json'), run('en', 2, 'rollback', '--json'));
  write('a.txt', 'draft');
  write('extra', 'untracked');
  const saved = zh('save', 'ui / api', '--scope', 'a.txt');
  assert.match(saved, /已保存.*"ui \/ api"/);
  assert.doesNotMatch(saved, /Saved|Scope|Compare|Names only/);
  assert.doesNotMatch(en('save', 'ui / api'), /\p{Script=Han}/u);
  write('a.txt', 'edited');
  write('notes.txt', 'notes');
  for (const args of [['list'], ['diff'], ['doctor'], ['rollback', '--dry-run']]) {
    assert.doesNotMatch(en(...args), /\p{Script=Han}/u);
    assert.doesNotMatch(zh(...args), /Label|Default|Compare|Staged|Working|Untracked|Supported|Readable|Preview|restore|save lock/i);
    assert.equal(zh(...args, '--json'), en(...args, '--json'));
  }
  assert.match(zh('doctor'), /可读取的检查点.*2/);
  assert.match(zh('--help'), /清单.*回执/);
  assert.match(zh('history', '--file', 'a.txt'), /工作区.*暂存区/);
  assert.match(run('zh', 2, 'recover'), /备份或另存/);
  assert.match(run('zh', 2, 'audit', '--out', 'relative'), /绝对路径/);
  assert.match(run('zh', 2, 'audit', '--out', 'relative', '--expect', 'bad'), /64 位/);
  assert.match(run('zh', 2, 'history', '--file', '../bad'), /不支持/);
  assert.match(run('zh', 2, 'backup', 'xxxx', '--vault', 'relative'), /编号无效/);
  assert.equal(run('zh', 2, 'recover', '--json'), run('en', 2, 'recover', '--json'));
  assert.match(en('diff'), /Changed before and after handoff: 1/);
  assert.match(zh('diff'), /交接前已有改动/);
});

function command(t) {
  const data = fixture(t);
  const result = (status, ...args) => {
    const p = spawnSync(process.execPath, [cli, ...args], {
      cwd: data.cwd, env: { ...data.env, LC_ALL: 'en_US.UTF-8' }, encoding: 'utf8',
    });
    assert.equal(p.status, status, p.stderr + p.stdout);
    if (status === 2) assert.ok(p.stderr.trim());
    return p;
  };
  const run = (...args) => result(...args).stdout;
  return { ...data, run, result };
}

test('Show the installed CLI version', t => {
  const { run } = command(t);
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(run(0, '--version').trim(), version);
  assert.deepEqual(JSON.parse(run(0, '--version', '--json')), { version });
  run(2, 'save', '--version');
  run(2, '--version', '--vault', 'unexpected');
});

test('Select the output language for a single command', t => {
  const { run } = command(t);
  assert.match(run(0, '--lang', 'zh', '--help'), /保存检查点/);
  assert.match(run(0, 'save', 'demo', '--lang=zh'), /已保存/);
  assert.match(run(0, 'check', '--lang=zh'), /通过/);
  assert.match(run(0, 'history', '--file', 'a.txt', '--lang=zh'), /工作区.*暂存区/);
  assert.match(run(0, 'rollback', '--dry-run', '--lang=zh'), /仅预览/);
  assert.match(run(0, 'diff'), /Working/);
  assert.equal(run(0, 'list', '--json'), run(0, 'list', '--json', '--lang=zh'));
  run(2, 'save', '--lang=bad');
  const invalid = spawnSync(process.execPath, [cli, '--lang', 'zh', '--oops'], {
    env: { ...process.env, LC_ALL: 'en_US.UTF-8' }, encoding: 'utf8',
  });
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /未知选项/);
});

test('option terminator makes --json positional', t => {
  const { cwd, env } = fixture(t);
  const p = spawnSync(process.execPath, [cli, 'unknown', '--', '--json'], { cwd, env: {...env, LC_ALL:'en_US.UTF-8'}, encoding:'utf8' });
  assert.equal(p.status, 2);
  assert.match(p.stderr, /^Error:/);
});

test('recover previews first, exports exact Git blobs and never changes the checkout', t => {
  const { git, write, ok, fail, cwd, read } = fixture(t);
  const target = mkdtempSync(join(tmpdir(), 'recover out '));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const file = '草稿 [1].bin';
  write(file, Buffer.from([0, 0xff, 10]));
  git('add', '--', file);
  write(file, Buffer.from([0, 0xfe, 13]));
  write('personal.txt', 'untracked');
  const point = ok('save');
  write(file, 'later work');
  const snapshot = () => [git('rev-parse','HEAD'), git('ls-files','--stage'), git('stash','list'), git('status','--porcelain'), read(file), read('personal.txt')];
  const before = snapshot();
  for (const layer of ['staged','working']) {
    const out = join(target, layer + '.bin');
    const args = ['recover', point.shortId, '--file', file, '--layer', layer, '--out', out];
    const preview = ok(...args);
    assert.equal(preview.dryRun, true);
    assert.equal(preview.bytes, 3);
    assert.throws(() => readFileSync(out), { code:'ENOENT' });
    fail(...args, '--confirm', 'wrong');
    fail(...args, '--confirm', preview.token, '--out', out + '.other');
    fail(...args.map(x => x === out ? out + '.other' : x), '--confirm', preview.token);
    const copy = ok(...args, '--confirm', preview.token);
    assert.equal(copy.dryRun, false);
    assert.equal(preview.verified, undefined);
    assert.equal(copy.verified, true);
    assert.equal(copy.blobOid, preview.blobOid);
    assert.equal(copy.blobOid, git('hash-object', '--no-filters', out));
    assert.equal(copy.sha256, createHash('sha256').update(readFileSync(out)).digest('hex'));
    fail(...args, '--confirm', preview.token);
    assert.deepEqual(readFileSync(out), Buffer.from(layer === 'staged' ? [0,255,10] : [0,254,13]));
  }
  for (const path of ['personal.txt', '../a.txt', '*', '.git/config', 'absent']) {
    fail('recover', point.id, '--file', path, '--layer', 'working', '--out', join(target, 'other.bin'));
  }
  fail('recover', point.id, '--file', file, '--layer', 'working', '--out', join(cwd, 'copy.bin'));
  assert.deepEqual(snapshot(), before);
});

test('recover refuses changed HEAD and symbolic links, even with a previous confirmation', t => {
  const { git, ok, fail, write } = fixture(t);
  const target = mkdtempSync(join(tmpdir(), 'recover out '));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const out = join(target, 'saved.txt');
  git('config','core.symlinks','false');
  write('link', 'A');
  const oid = git('rev-parse','HEAD:a.txt');
  git('update-index','--add','--cacheinfo','120000',oid,'link');
  git('commit','-qm','link fixture');
  const { id } = ok('save');
  fail('recover', id, '--layer', 'staged', '--file', 'link', '--out', out);
  const args = ['recover', id, '--layer', 'working', '--file', 'a.txt', '--out', out];
  const { token } = ok(...args);
  write('a.txt','later');
  git('commit','-qam','new head');
  fail(...args, '--confirm', token);
  assert.throws(() => readFileSync(out), { code:'ENOENT' });
});

test('recover refuses output inside a bare Git directory and trailing separators', t => {
  const { git, ok, fail } = fixture(t);
  const target = mkdtempSync(join(tmpdir(), 'recover bare '));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const bare = join(target, 'other');
  git('init', '--bare', '-q', bare);
  const { id } = ok('save');
  for (const out of [join(bare, 'objects', 'note'), join(target, 'new') + '/']) {
    fail('recover', id, '--layer', 'working', '--file', 'a.txt', '--out', out);
  }
});

test('recover requires another preview when the output folder is replaced', t => {
  const { ok, fail } = fixture(t);
  const root = mkdtempSync(join(tmpdir(), 'recover identity '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'dest');
  const old = join(root, 'old');
  mkdirSync(dir);
  const out = join(dir, 'copy');
  const args = ['recover', ok('save').id, '--layer', 'working', '--file', 'a.txt', '--out', out];
  const { token } = ok(...args);
  renameSync(dir, old);
  mkdirSync(dir);
  fail(...args, '--confirm', token);
  for (const folder of [dir, old]) assert.throws(() => readFileSync(join(folder, 'copy')), { code: 'ENOENT' });
  ok(...args, '--confirm', ok(...args).token);
  assert.equal(readFileSync(out, 'utf8'), 'A');
});

test('recover displays literal percent placeholders in a filename', t => {
  const { git, ok, write, cwd, env } = fixture(t);
  const root = mkdtempSync(join(tmpdir(), 'recover display '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write('test%s.txt', 'content');
  git('add', '--', 'test%s.txt');
  const text = execFileSync(process.execPath, [cli, 'recover', ok('save').id, '--layer', 'working',
    '--file', 'test%s.txt', '--out', join(root, 'copy')], { cwd, env, encoding: 'utf8' });
  assert.match(text, /test%s\.txt" working →/);
});

test('recover rejects inconsistent source bytes and failed readback without touching the original', t => {
  const { cwd, env, ok, read } = fixture(t);
  const root = mkdtempSync(join(tmpdir(), 'recover audit '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = ok('save').id;
  for (const fault of ['source', 'readback']) {
    const out = join(root, fault);
    const args = ['recover', id, '--layer', 'working', '--file', 'a.txt', '--out', out];
    const { token } = ok(...args);
    // Inject faults only in the disposable CLI process, never into the repository.
    const hook = `
      import fs from 'node:fs';
      import cp from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const exec = cp.execFileSync, read = fs.readSync, open = fs.openSync;
      let target;
      fs.openSync = (...args) => {
        const fd = open(...args);
        if (args[1] === 'wx+') target = fd;
        return fd;
      };
      if ('${fault}' === 'source') cp.execFileSync = (cmd, args, opts) =>
        args.includes('cat-file') && args.includes('blob') ? Buffer.from('B') : exec(cmd, args, opts);
      else fs.readSync = (fd, buffer, ...rest) => {
        const n = read(fd, buffer, ...rest);
        if (n && fd === target) buffer[0] ^= 1;
        return n;
      };
      syncBuiltinESMExports();
    `;
    const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(hook),
      cli, ...args, '--confirm', token, '--json'], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(result.stdout, '');
    assert.match(JSON.parse(result.stderr).error, fault === 'source' ? /integrity/ : /Export failed/);
    assert.throws(() => readFileSync(out), { code: 'ENOENT' });
    assert.equal(read('a.txt'), 'A');
  }
});

test('recover verifies empty files and multi-chunk binary output', t => {
  const { ok, write, git } = fixture(t);
  const root = mkdtempSync(join(tmpdir(), 'recover chunks '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cases = [['empty', Buffer.alloc(0)], ['large', Buffer.alloc(131073, 0xab)]];
  for (const [file, data] of cases) write(file, data);
  git('add', '--', 'empty', 'large');
  const id = ok('save').id;
  for (const [file, data] of cases) {
    const out = join(root, file);
    const args = ['recover', id, '--layer', 'staged', '--file', file, '--out', out];
    const receipt = ok(...args, '--confirm', ok(...args).token);
    assert.equal(receipt.sha256, createHash('sha256').update(data).digest('hex'));
    assert.deepEqual(readFileSync(out), data);
  }
});

test('Filter checkpoints by current branch and commit', t => {
  const { run, git, ok } = command(t);
  const first = ok('save', 'main work');
  git('switch', '-qc', 'other');
  assert.deepEqual(ok('list', '--current'), []);
  const other = ok('save', 'other work');
  assert.deepEqual(ok('list', '--current').map(p => p.id), [other.id]);
  assert.ok(ok('list').some(p => p.id === first.id));
  assert.doesNotMatch(run(0, 'list', '--current'), /main work/);
  run(2, 'save', '--current');
  run(2, '--version', '--current');
});

test('Limit the number of checkpoints displayed', t => {
  const { run, ok, git } = command(t);
  ok('save', 'first');
  const latest = ok('save', 'second');
  git('switch', '-qc', 'other');
  ok('save', 'third');
  git('switch', '-q', 'main');
  assert.deepEqual(ok('list', '--current', '--limit', '1').map(p => p.id), [latest.id]);
  assert.equal(ok('list', '--limit=1')[0].label, 'third');
  assert.equal(ok('list').length, 3);
  assert.doesNotMatch(run(0, 'list', '--limit=1'), /handoff save/);
  for (const value of ['0', '1.5', 'NaN', '9007199254740992']) run(2, 'list', '--limit=' + value);
  run(2, 'save', '--limit=1');
});

test('Find checkpoints by a literal label fragment', t => {
  const { run, ok } = command(t);
  const first = ok('save', '登录[UI]');
  ok('save', '登录xUI');
  assert.deepEqual(ok('list', '--search', '[UI]', '--limit=1').map(p => p.id), [first.id]);
  assert.deepEqual(ok('list', '--search=ui'), []);
  assert.match(run(0, 'list', '--search=absent'), /No matching labels/);
  run(2, 'list', '--search=');
  run(2, 'save', '--search=foo');
});

test('list filters reject duplicates and offline vault combinations', t => {
  const { run, ok } = command(t);
  assert.match(run(0, 'list', '--search=x'), /No checkpoints/);
  for (const flag of ['--current', '--limit=1', '--search=x']) {
    run(2, 'list', flag, flag);
    assert.match(run(2, 'list', flag, '--vault', 'missing'), /^$/);
    run(2, 'backup', flag);
  }
  assert.deepEqual(ok('list'), []);
});

test('Summarize changed paths without printing their names', t => {
  const { run, ok, write, git } = command(t);
  write('a.txt', 'draft');
  ok('save', 'private label');
  write('a.txt', 'changed');
  git('add', 'a.txt');
  write('notes.txt', 'new');
  const stat = ok('diff', '--stat');
  assert.deepEqual(stat, { files: 2, staged: 1, working: 1, addedUntracked: 1, removedUntracked: 0, overlaps: 1 });
  const text = run(0, 'diff', '--stat');
  assert.match(text, /Changed paths: 2/);
  assert.doesNotMatch(text, /a\.txt|notes|private label/);
  run(2, 'save', '--stat');
});

test('List changed names once across all layers', t => {
  const { run, ok, git, write } = command(t);
  ok('save');
  assert.deepEqual(ok('diff', '--name-only'), []);
  write('a.txt', 'changed');
  git('add', 'a.txt');
  write('-other file', 'x');
  assert.deepEqual(ok('diff', '--name-only'), ['-other file', 'a.txt']);
  assert.equal(run(0, 'diff', '--name-only'), '"-other file"\n"a.txt"\n');
  run(2, 'diff', '--stat', '--name-only');
  run(2, 'save', '--name-only');
});

test('Set a per-check file budget', t => {
  const { run, ok, write, result } = command(t);
  ok('save', '--scope', 'a.txt', '--scope', 'b.txt');
  write('a.txt', 'B');
  assert.equal(ok('check', '--max-files=1').maxFiles, 1);
  write('b.txt', 'B');
  assert.equal(JSON.parse(run(1, 'check', '--max-files=1', '--json')).overLimit, true);
  const quiet = result(1, 'check', '--max-files', '1', '--quiet');
  assert.equal(quiet.stdout, '');
  assert.equal(quiet.stderr, '');
  assert.equal(ok('check').maxFiles, 20);
  write('.env', 'example');
  const report = JSON.parse(run(1, 'check', '--max-files=100', '--json'));
  assert.deepEqual(report.protectedPaths, ['.env']);
  assert.deepEqual(report.outOfScopePaths, ['.env']);
  for (const value of ['0', '1.2', 'NaN', '1e3', '-1']) run(2, 'check', '--max-files=' + value);
  run(2, 'save', '--max-files=5');
  run(2, 'check', '--max-files', '1', '--max-files=100');
  run(2, 'check', '--max-files=bad', '--max-files', '2');
});

test('Support silent policy checks in automation', t => {
  const { run, ok, write, result } = command(t);
  assert.equal(run(2, 'check', '--quiet'), '');
  ok('save');
  const quiet0 = result(0, 'check', '--quiet');
  assert.equal(quiet0.stdout, '');
  assert.equal(quiet0.stderr, '');
  write('.env', 'dummy');
  const quiet1 = result(1, 'check', '--quiet');
  assert.equal(quiet1.stdout, '');
  assert.equal(quiet1.stderr, '');
  assert.match(run(1, 'check'), /Protected/);
  run(2, 'check', '--quiet', '--json');
  run(2, 'save', '--quiet');
  run(2, '--version', '--quiet', '--json');
});

test('quiet never reports success for informational shortcuts', t => {
  const { run } = command(t);
  for (const extra of ['--help', '-h', '--version', '--json']) {
    assert.equal(run(2, 'check', '--quiet', extra), '');
  }
  assert.equal(run(2, '--quiet', '--help'), '');
  assert.match(run(0, 'check', '--help'), /Git Handoff/);
});

test('error format ignores positional --json after the option terminator', t => {
  const { result } = command(t);
  for (const args of [['unknown'], ['--unknown']]) {
    assert.match(result(2, ...args, '--', '--json').stderr, /^Error:/);
    assert.ok(JSON.parse(result(2, ...args, '--json', '--', '--json').stderr).error);
  }
});

test('review options cannot be repeated or routed to recovery', t => {
  const { run } = command(t);
  run(0, 'save');
  for (const [cmd, flag] of [['diff', '--stat'], ['diff', '--name-only'], ['check', '--quiet'], ['check', '--max-files=2']]) {
    run(2, cmd, flag, flag);
    run(2, 'list', '--vault', 'missing', flag);
    run(2, 'recover', flag);
  }
});

test('current hides old HEAD on the same branch without losing historical IDs', t => {
  const { git, ok } = command(t);
  const point = ok('save', 'old');
  git('commit', '--allow-empty', '-qm', 'advance');
  assert.deepEqual(ok('list', '--current'), []);
  assert.equal(ok('list', '--search=old')[0].shortId, point.shortId);
});

test('help names both commands that return exit 1 for review', t => {
  const { cwd, env } = fixture(t);
  const options = { cwd, env, encoding: 'utf8', windowsHide: true };
  const result = spawnSync(process.execPath, [cli, 'coverage', '--json'], options);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).points, []);
  for (const lang of ['en', 'zh']) {
    const help = execFileSync(process.execPath, [cli, '--help', '--lang', lang], options);
    assert.match(help, /Ctrl-C.*130/);
    assert.match(help, /1 [^\n]*check[^\n]*coverage[^\n]*2 /);
  }
});
