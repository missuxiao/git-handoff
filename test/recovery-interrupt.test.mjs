import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));

// Only the child CLI has its filesystem calls intercepted. process.exit bypasses
// exception handlers and finally blocks; this is not a simulated power failure.
function hook(fault) {
  const code = `
    import fs from 'node:fs';
    import { basename, join } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    const readDir = fs.readdirSync;
    const out = process.argv[process.argv.indexOf('--out') + 1];
    let inserted = false;
    fs.readdirSync = (dir, ...args) => {
      const names = readDir(dir, ...args);
      if ('${fault}' === 'scan' && !inserted && args[0]?.encoding === 'buffer') {
        fs.writeFileSync(join(dir, 'after-scan.txt'), 'concurrent', { flag: 'wx' });
        inserted = true;
      }
      return names;
    };
    const link = fs.linkSync;
    fs.linkSync = (from, to) => {
      const name = basename(to);
      if ('${fault}' === 'manifest' && name === 'point-' + process.argv[3] + '.json') process.exit(76);
      if ('${fault}' === 'race' && name === 'contested.txt') fs.writeFileSync(to, 'other writer', {flag: 'wx'});
      link(from, to);
      if (name.endsWith('.handoff.json')) {
        if ('${fault}' === 'receipt-change') fs.writeFileSync(out, 'other');
        if ('${fault}' === 'receipt-remove') fs.unlinkSync(join(out, 'one.txt'));
      }
      if ('${fault}' === 'tree' && ['one.txt', 'two.txt'].includes(name)) process.exit(77);
    };
    syncBuiltinESMExports();
  `;
  return ['--import', 'data:text/javascript,' + encodeURIComponent(code)];
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'rescue interruption '));
  const repo = join(root, 'project');
  const vault = join(root, 'vault');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  mkdirSync(repo);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'absent'), GIT_CEILING_DIRECTORIES: root });
  const opts = { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: 'pipe' };
  const git = (...args) => execFileSync('git', args, opts);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'maintenance.auto', 'false');
  git('config', 'gc.auto', '0');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'one.txt'), 'one');
  writeFileSync(join(repo, 'two.txt'), 'two');
  git('add', '.');
  git('commit', '-qm', 'base');
  function run(args, exit = 0, fault) {
    const preload = fault ? hook(fault) : [];
    const child = spawnSync(process.execPath, [...preload, cli, ...args, '--json'], opts);
    if (child.error) throw child.error;
    assert.equal(child.status, exit, [args[0], child.stderr, child.stdout].join('\n'));
    if (!exit) return JSON.parse(child.stdout);
    assert.equal(child.stdout, '');
    if (exit === 2) assert.ok(JSON.parse(child.stderr).error);
  }
  function confirm(args, exit, fault) {
    const plan = run(args);
    assert.equal(plan.dryRun, true);
    assert.ok(plan.token);
    const receipt = run([...args, '--confirm', plan.token], exit, fault);
    if (!exit) assert.equal(receipt.verified, true);
  }
  const { id } = run(['save']);
  confirm(['backup', id, '--vault', vault]);
  writeFileSync(join(repo, 'one.txt'), 'later index');
  git('add', '--', 'one.txt');
  writeFileSync(join(repo, 'one.txt'), 'later work');
  writeFileSync(join(repo, 'private.txt'), 'untracked');
  return { root, repo, vault, id, run, confirm };
}

// Detect even byte-level changes to the raw Git index, refs, metadata or drafts.
function inventory(root) {
  const files = new Map();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(path, createHash('sha256').update(readFileSync(path)).digest('hex'));
  }
  return files;
}

test('exiting just before backup manifest publication leaves only the old point visible and permits retry', t => {
  const { repo, vault, id, run, confirm } = setup(t);
  const next = run(['save']).id;
  const before = inventory(repo);
  const old = inventory(vault);
  const args = ['backup', next, '--vault', vault];
  confirm(args, 76, 'manifest');
  assert.deepEqual(run(['list', '--vault', vault]).map(p => p.id), [id]);
  assert.equal(run(['verify', id, '--vault', vault]).verified, true);
  run(['verify', next, '--vault', vault], 2);
  confirm(args);
  assert.equal(run(['verify', next, '--vault', vault]).verified, true);
  const after = inventory(vault);
  for (const [name, hash] of old) assert.equal(after.get(name), hash);
  assert.deepEqual(inventory(repo), before);
});

test('an interrupted tree export is visibly incomplete; neither it nor a competing writer is overwritten', t => {
  const { root, repo, vault, id, run, confirm } = setup(t);
  const before = inventory(repo);
  const saved = inventory(vault);
  const recover = ['recover', id, '--vault', vault, '--layer', 'working'];
  const tree = out => [...recover, '--tree', '--out', out];
  const partial = join(root, 'partial');
  confirm(tree(partial), 77, 'tree');
  assert.equal(readdirSync(partial).filter(name => name.endsWith('.txt')).length, 1);
  assert.equal(existsSync(join(partial, '.handoff-incomplete')), true);
  assert.equal(existsSync(partial + '.handoff.json'), false);
  const interrupted = inventory(partial);
  run(['audit', '--out', partial], 2);
  run(tree(partial), 2);
  const retry = join(root, 'retry');
  confirm(tree(retry));
  assert.equal(existsSync(join(retry, '.handoff-incomplete')), false);
  assert.equal(existsSync(retry + '.handoff.json'), true);
  run(['audit', '--out', retry]);
  for (const name of ['one', 'two']) assert.equal(readFileSync(join(retry, name + '.txt'), 'utf8'), name);
  const target = join(root, 'contested.txt');
  confirm([...recover, '--file', 'one.txt', '--out', target], 2, 'race');
  assert.equal(readFileSync(target, 'utf8'), 'other writer');
  assert.equal(existsSync(target + '.handoff.json'), false);
  assert.deepEqual(inventory(partial), interrupted);
  assert.deepEqual(inventory(repo), before);
  assert.deepEqual(inventory(vault), saved);
});

test('publishing a receipt is not proof the output still matches', t => {
  const {root, repo, vault, id, run, confirm} = setup(t);
  const before = inventory(repo);
  const base = ['recover', id, '--vault', vault, '--layer', 'working'];
  const file = join(root, 'lone');
  confirm([...base, '--file', 'one.txt', '--out', file], 2, 'receipt-change');
  assert.equal(readFileSync(file, 'utf8'), 'other');
  run(['audit', '--out', file], 2);
  const tree = join(root, 'whole');
  confirm([...base, '--tree', '--out', tree], 2, 'receipt-remove');
  assert.equal(existsSync(join(tree, 'one.txt')), false);
  run(['audit', '--out', tree], 2);
  assert.deepEqual(inventory(repo), before);
});

test('audit rejects an extra file added during a directory scan', t => {
  const {root, vault, id, run, confirm} = setup(t);
  const tree = join(root, 'copy');
  confirm(['recover', id, '--vault', vault, '--layer', 'working', '--tree', '--out', tree]);
  run(['audit', '--out', tree], 2, 'scan');
  assert.equal(readFileSync(join(tree, 'after-scan.txt'), 'utf8'), 'concurrent');
});
