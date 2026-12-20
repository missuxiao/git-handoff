import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));
const file = 'src/草稿 [1].bin';
const staged = Buffer.from([0, 66, 0xff]);
const working = Buffer.from([0, 67, 0xfe]);

function client(opts) {
  function run(status, ...args) {
    const result = spawnSync(process.execPath, [cli, ...args, '--json'], opts);
    if (result.error) throw result.error;
    assert.equal(result.status, status, [args.join(' '), result.stderr, result.stdout].join('\n'));
    if (!status) return JSON.parse(result.stdout);
    assert.equal(result.stdout, '');
    assert.ok(JSON.parse(result.stderr).error);
  }
  const ok = (...args) => run(0, ...args);
  const fail = (...args) => run(2, ...args);
  function preview(args) {
    const plan = ok(...args);
    assert.equal(plan.dryRun, true);
    assert.ok(plan.token);
    return plan.token;
  }
  function confirm(args, token, id) {
    const receipt = ok(...args, '--confirm', token);
    assert.equal(receipt.id, id);
    assert.equal(receipt.dryRun, false);
    assert.equal(receipt.verified, true);
  }
  return { ok, fail, preview, confirm };
}

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'offline rescue ')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const repo = join(root, 'project');
  mkdirSync(join(repo, 'src'), { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, { GIT_CONFIG_GLOBAL: join(root, 'absent'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: root });
  const opts = { cwd: repo, env, encoding: 'utf8', stdio: 'pipe', windowsHide: true };
  const git = (...args) => execFileSync('git', args, opts).trimEnd();
  const write = (path, data) => writeFileSync(join(repo, path), data);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('config', 'maintenance.auto', 'false');
  write('.gitignore', 'ignored.txt\n');
  write('removed.txt', 'before deletion');
  write(file, 'A');
  git('add', '.');
  git('commit', '-qm', 'base');
  write(file, 'personal');
  git('stash', 'push', '-qm', 'personal');
  write(file, staged);
  git('add', '--', file);
  write(file, working);
  write('draft.txt', 'untracked');
  write('ignored.txt', 'ignored');
  const online = client(opts);
  const point = online.ok('save', 'before');
  git('switch', '-qc', 'other');
  git('rm', '-q', 'removed.txt');
  git('commit', '-qam', 'later');
  write(file, 'new index');
  git('add', '--', file);
  write(file, 'latest work');
  function state() {
    return [git('rev-parse', 'HEAD'), git('symbolic-ref', 'HEAD'), git('stash', 'list', '--format=%H'),
      readFileSync(join(repo, '.git', 'index')), existsSync(join(repo, 'removed.txt')),
      ...[file, 'draft.txt', 'ignored.txt'].map(name => readFileSync(join(repo, name)))];
  }
  return { root, repo, env, online, point, state };
}

test('historical recovery can export, but never reinterprets an old checkpoint as the current baseline', t => {
  const { root, repo, online, point, state } = fixture(t);
  const before = state();
  const versions = online.ok('history', '--file', file);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].id, point.id);
  assert.notEqual(versions[0].working.blobOid, versions[0].staged.blobOid);
  assert.deepEqual(online.ok('history', '--file', 'draft.txt'), []);
  online.fail('history', '--file', '../bad');
  online.fail('history', '--file', file, '--layer', 'staged');
  for (const args of [['diff', point.id], ['check', point.id], ['rollback', point.id, '--dry-run']]) {
    online.fail(...args);
  }
  const out = join(root, 'copy.bin');
  const args = ['recover', point.shortId, '--file', file, '--layer', 'working', '--out', out];
  const token = online.preview(args);
  assert.equal(existsSync(out), false);
  online.confirm(args, token, point.id);
  assert.deepEqual(readFileSync(out), working);
  online.fail('recover', point.id, '--tree', '--layer', 'working', '--out', join(repo, 'invalid'));
  assert.deepEqual(state(), before);
});

test('two checkpoints survive loss of the repository: list, verify and recover offline without Git', t => {
  const { root, repo, env, online, point, state } = fixture(t);
  const latest = online.ok('save', 'after');
  const before = state();
  const vault = join(root, 'backups');
  for (const { id } of [point, latest]) {
    const args = ['backup', id, '--vault', vault];
    const token = online.preview(args);
    if (id === point.id) assert.equal(existsSync(vault), false);
    online.confirm(args, token, id);
  }
  assert.deepEqual(state(), before);

  // Only the portable directory remains. No repository, cached absolute path or Git executable.
  const moved = join(root, 'moved backup');
  renameSync(vault, moved);
  rmSync(repo, { recursive: true, maxRetries: 3 });
  const offlineEnv = Object.fromEntries(Object.entries(env).filter(([k]) => !/^path$/i.test(k)));
  offlineEnv.PATH = join(root, 'empty-path');
  mkdirSync(offlineEnv.PATH);
  const opts = { cwd: root, env: offlineEnv, encoding: 'utf8', windowsHide: true };
  assert.equal(spawnSync('git', ['--version'], opts).error?.code, 'ENOENT');
  const offline = client(opts);
  const points = offline.ok('list', '--vault', moved);
  const removed = offline.ok('history', '--vault', moved, '--file', 'removed.txt');
  assert.deepEqual(removed.map(v => v.id), [point.id]);
  const versions = offline.ok('history', '--vault', moved, '--file', file);
  assert.deepEqual(versions.map(v => v.id), [latest.id, point.id]);
  const index = offline.ok('files', removed[0].shortId, '--vault', moved, '--layer', 'working');
  assert.deepEqual(index.files.map(e => e.path).sort(), ['.gitignore', 'removed.txt', file]);
  assert.deepEqual(offline.ok('history', '--vault', moved, '--file', 'draft.txt'), []);
  assert.deepEqual(points.map(p => p.id).sort(), [point.id, latest.id].sort());
  for (const { id, shortId } of points) {
    assert.ok(shortId);
    const result = offline.ok('verify', shortId, '--vault', moved);
    assert.equal(result.id, id);
    assert.equal(result.verified, true);
  }
  const tree = (id, layer, out) => ['recover', id, '--vault', moved, '--layer', layer, '--tree', '--out', out];
  const out = join(root, 'earlier');
  const other = join(root, 'later');
  const args = tree(point.id, 'working', out);
  const token = offline.preview(args);
  offline.fail(...tree(point.id, 'staged', out), '--confirm', token);
  offline.fail(...tree(point.id, 'working', other), '--confirm', token);
  assert.equal(existsSync(out) || existsSync(other), false);
  offline.confirm(args, token, point.id);
  offline.fail(...args, '--confirm', token);
  assert.deepEqual(readFileSync(join(out, file)), working);
  assert.equal(readFileSync(join(out, 'removed.txt'), 'utf8'), 'before deletion');
  assert.equal(existsSync(join(out, 'draft.txt')), false);
  assert.equal(existsSync(join(out, 'ignored.txt')), false);

  const saved = join(root, 'staged.bin');
  const single = ['recover', point.id, '--vault', moved, '--layer', 'staged', '--file', file, '--out', saved];
  offline.confirm(single, offline.preview(single), point.id);
  assert.deepEqual(readFileSync(saved), staged);
  const newer = tree(latest.id, 'working', other);
  offline.confirm(newer, offline.preview(newer), latest.id);
  assert.equal(readFileSync(join(other, file), 'utf8'), 'latest work');
  assert.equal(existsSync(join(other, 'removed.txt')), false);
});

test('verified file history distinguishes deletion, empty data, damage and unreadable manifests without Git', t => {
  const { root, repo, env, online, point } = fixture(t);
  writeFileSync(join(repo, file), '');
  const later = online.ok('save', 'empty working copy');
  const vault = join(root, 'offline');
  for (const {id} of [point, later]) {
    const args = ['backup', id, '--vault', vault];
    online.confirm(args, online.preview(args), id);
  }
  const opts = {cwd:root, env:{...env, PATH:''}, encoding:'utf8', windowsHide:true};
  const query = (name, status=0) => {
    const p = spawnSync(process.execPath, [cli,'history','--verify','--vault',vault,'--file',name,'--json'],opts);
    assert.equal(p.status,status,p.stderr+p.stdout);
    assert.equal(p.stderr,'');
    assert.ok(!p.stdout.includes(root) && !p.stdout.includes('empty working copy'));
    return JSON.parse(p.stdout);
  };
  const deleted = query('removed.txt');
  assert.deepEqual(deleted.map(p => [p.id,p.working,p.staged]), [
    [later.id,'absent','absent'], [point.id,'verified','verified'],
  ]);
  assert.equal(query(file)[0].working,'verified');
  assert.ok(query('never').every(p => p.working === 'absent' && p.staged === 'absent'));
  const offline = client(opts);
  const recover = ['recover',point.id,'--vault',vault,'--file','removed.txt','--layer','working','--out',join(root,'found')];
  offline.confirm(recover, offline.preview(recover), point.id);
  assert.equal(readFileSync(join(root,'found'),'utf8'),'before deletion');
  const record = join(vault,'point-'+later.id+'.json');
  const empty = createHash('sha256').update('').digest('hex');
  const blob = join(vault,'blob-'+empty+'.z');
  writeFileSync(blob,'broken');
  assert.deepEqual(query('removed.txt'),deleted);
  const partial = query(file,2);
  assert.equal(partial[0].working,'failed');
  assert.equal(partial[0].staged,'verified');
  assert.equal(partial[1].working,'verified');
  assert.equal(readFileSync(blob,'utf8'),'broken');
  writeFileSync(record,'{}');
  const mixed = query(file,2);
  assert.equal(mixed.find(p=>p.id===later.id).readable,false);
  assert.equal(mixed.find(p=>p.id===point.id).working,'verified');
  for(const args of [['history','--file',file],['history','--vault',vault,'--file',file,'--verify'],
    ['history','--vault',vault,'--file','../escape'],['recover',point.id,'--vault',vault,'--layer','working','--tree','--out',join(root,'bad')],
    ['save'],['doctor','--vault',vault],['verify',point.id,'--vault',vault]]) offline.fail(...args,'--verify');
});

test('verified history rejects a changed object or manifest during the scan', t => {
  const { root, online, env, point } = fixture(t);
  const vault = join(root, 'scan');
  const args = ['backup', point.id, '--vault', vault];
  online.confirm(args, online.preview(args), point.id);
  const hash = createHash('sha256').update(working).digest('hex');
  for (const name of ['blob-' + hash + '.z', 'point-' + point.id + '.json']) {
    const target = join(vault, name);
    const before = readFileSync(target);
    // Change only the disposable fixture at the second inventory, after reading the blob.
    const hook = [
      "import fs from 'node:fs';",
      "import { syncBuiltinESMExports } from 'node:module';",
      "const original = fs.readdirSync; let count = 0;",
      "fs.readdirSync = (...args) => {",
      "  if (args[0] === process.env.TEST_VAULT && ++count === 2) fs.appendFileSync(process.env.TEST_TARGET, 'x');",
      "  return original(...args);",
      "}; syncBuiltinESMExports();",
    ].join('\n');
    const p = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(hook),
      cli, 'history', '--file', file, '--vault', vault, '--verify', '--json'],
      {cwd:root, env:{...env, TEST_TARGET:target, TEST_VAULT:vault}, encoding:'utf8'});
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.equal(p.stdout, '');
    assert.match(JSON.parse(p.stderr).error, /changed/i);
    assert.equal(readFileSync(target).length, before.length + 1);
    writeFileSync(target,before);
  }
});

test('coverage reports gaps without names and rejects unrelated switches', t => {
  const { repo, env, online, state, point } = fixture(t);
  const before = state();
  const run = (...args) => spawnSync(process.execPath, [cli, 'coverage', ...args], { cwd: repo, env, encoding: 'utf8' });
  const result = run('--json');
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    checked: false, untracked: 1, points: [{ id: point.id, shortId: point.shortId, status: 'unchecked' }],
  });
  assert.match(run('--lang', 'zh').stdout, /未检查/);
  assert.match(run('--lang', 'en').stdout, /not checked/i);
  for (const args of [[point.id], ['--file', file], ['--verify'], ['--vault', repo, '--vault', repo], ['--dry-run']])
    online.fail('coverage', ...args);
  assert.deepEqual(state(), before);
});
