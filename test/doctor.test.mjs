import { slowSave } from './slow-save.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/cli.js', import.meta.url));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff doctor '));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
  env.GIT_CEILING_DIRECTORIES = tmpdir();
  const opts = { cwd, env, encoding: 'utf8', stdio: 'pipe' };
  const git = (...args) => execFileSync('git', args, opts).trimEnd();
  const diagnose = expectedFailure => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, 'doctor', '--json'], opts);
    assert.equal(status, expectedFailure ? 2 : 0, stdout + stderr);
    assert.ok(!(stdout + stderr).includes(basename(cwd)), 'diagnostic leaked repository path');
    assert.doesNotMatch(stdout + stderr, /private-label|private-lock|private-draft|private-broken/);
    const report = JSON.parse(stdout);
    assert.equal(report.ok, !expectedFailure);
    assert.ok(report.checks.every(c => typeof c.ok === 'boolean' && c.message.length > 0));
    if (expectedFailure) assert.ok(report.checks.some(c => c.name === expectedFailure && !c.ok));
    else assert.ok(report.checks.length >= 3 && report.checks.every(c => c.ok));
    return report.checks.find(c => c.name === 'checkpoints');
  };
  const init = () => {
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial', '--allow-empty');
  };
  const save = () => JSON.parse(execFileSync(process.execPath, [cli, 'save', 'private-label', '--json'], opts));
  return { cwd, opts, init, git, diagnose, save, dir: join(cwd, '.git', 'git-handoff') };
}

test('doctor rejects unsupported repositories and never initializes checkpoint storage', t => {
  const { git, init, diagnose, dir } = fixture(t);
  diagnose('repository');
  init();
  diagnose();
  assert.equal(existsSync(dir), false);
  git('switch', '-q', '--detach', 'HEAD');
  diagnose('repository');
  assert.equal(existsSync(dir), false);
});

test('doctor reports a save lock without reading or removing it', t => {
  const { init, diagnose, save, dir } = fixture(t);
  init();
  save();
  diagnose();
  const lock = join(dir, 'save.lock');
  writeFileSync(lock, 'private-lock');
  diagnose('save.lock');
  assert.equal(readFileSync(lock, 'utf8'), 'private-lock');
});

test('doctor reports a missing checkpoint ref without repairing or removing its metadata', t => {
  const { git, init, diagnose, save, dir } = fixture(t);
  init();
  const { id, oid } = save();
  const file = join(dir, `${id}.json`);
  const original = readFileSync(file, 'utf8');
  git('update-ref', '-d', `refs/git-handoff/${id}`, oid);
  diagnose('checkpoints');
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.equal(git('for-each-ref', 'refs/git-handoff/'), '');
});

const emptyCounts = { valid: 0, metadataOnly: 0, refOnly: 0, invalidMetadata: 0, invalidPair: 0 };

test('doctor counts complete records under a save lock and ignores other worktree prefixes', t => {
  const { git, init, save, diagnose, dir } = fixture(t);
  init();
  assert.deepEqual(diagnose().counts, emptyCounts);
  const { id, oid } = save();
  // Linked worktrees share the ref namespace, but not the first eight ID digits.
  const foreign = (id[0] === '0' ? '1' : '0') + id.slice(1);
  git('update-ref', 'refs/git-handoff/' + foreign, oid);
  writeFileSync(join(dir, 'save.lock'), 'private-lock');
  const checkpoint = diagnose('save.lock');
  assert.deepEqual(checkpoint.counts, { ...emptyCounts, valid: 1 });
  assert.equal(git('rev-parse', 'refs/git-handoff/' + foreign), oid);
});

test('doctor counts mixed failures once each without changing the checkout or evidence', t => {
  const { cwd, git, init, save, diagnose, dir } = fixture(t);
  init();
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  const tracked = join(cwd, 'tracked.txt');
  const draft = join(cwd, 'private-draft');
  writeFileSync(tracked, 'committed');
  git('add', 'tracked.txt');
  git('commit', '-qm', 'tracked');
  writeFileSync(tracked, 'personal stash');
  git('stash', 'push', '-qm', 'personal');
  writeFileSync(tracked, 'index');
  git('add', 'tracked.txt');
  writeFileSync(tracked, 'worktree');
  writeFileSync(draft, 'private-draft');
  const [good, meta, ref, broken, mismatch] = Array.from({ length: 5 }, () => save());
  git('update-ref', '-d', 'refs/git-handoff/' + meta.id, meta.oid);
  unlinkSync(join(dir, ref.id + '.json'));
  writeFileSync(join(dir, broken.id + '.json'), '{"private-broken":');
  git('update-ref', 'refs/git-handoff/' + mismatch.id, 'HEAD', mismatch.oid);

  const snapshot = () => ({
    files: readdirSync(dir).sort().map(file => [file, readFileSync(join(dir, file))]),
    refs: git('for-each-ref'), head: git('rev-parse', 'HEAD'), branch: git('symbolic-ref', 'HEAD'),
    index: git('ls-files', '--stage', '-z'), stash: git('stash', 'list', '--format=%H'),
    tracked: readFileSync(tracked), draft: readFileSync(draft),
  });
  const before = snapshot();
  const result = diagnose('checkpoints');
  assert.deepEqual(result.counts, { valid: 1, metadataOnly: 1, refOnly: 1, invalidMetadata: 1, invalidPair: 1 });
  assert.ok(!JSON.stringify(result).includes(good.id));
  assert.deepEqual(diagnose('checkpoints'), result);
  assert.deepEqual(snapshot(), before);
});

test('doctor does not report zero for a changing or incomplete inventory', t => {
  const { init, cwd, opts, save, dir } = fixture(t);
  init();
  save();
  // Inject a deterministic change at the Git boundary in the test subprocess only.
  const preload = join(cwd, 'during-check.cjs');
  writeFileSync(preload, `
    const cp = require('node:child_process');
    const original = cp.spawnSync;
    cp.spawnSync = (command, args, options) => {
      const result = original(command, args, options);
      if (command === 'git' && args.includes('for-each-ref')) {
        if (process.env.TEST_INSPECTION === 'guard') {
          require('node:fs').writeFileSync('.git/git-handoff/save.guard', 'private-broken');
        } else if (process.env.TEST_INSPECTION === 'change') {
          require('node:fs').writeFileSync('.git/git-handoff/save.lock', 'private-lock');
        } else {
          result.stderr = Buffer.from('private-warning');
        }
      }
      return result;
    };
    require('node:module').syncBuiltinESMExports();
  `);
  for (const [mode, reason] of [['warning', 'INSPECTION_FAILED'], ['change', 'STATE_CHANGED'], ['guard', 'STATE_CHANGED']]) {
    const r = spawnSync(process.execPath, ['--require', preload, cli, 'doctor', '--json'], {
      ...opts, env: { ...opts.env, TEST_INSPECTION: mode },
    });
    assert.equal(r.status, 2, r.stderr + r.stdout);
    assert.doesNotMatch(r.stdout + r.stderr, /private-/);
    const { checks } = JSON.parse(r.stdout);
    if (mode === 'change') unlinkSync(join(dir, 'save.lock'));
    if (mode !== 'warning') assert.equal(checks.find(c => c.name === 'save.lock').ok, false);
    const check = checks.find(c => c.name === 'checkpoints');
    assert.equal(check.reason, reason);
    assert.equal(check.counts, undefined);
  }
});

test('Git trace output does not invalidate a healthy reference inventory', t => {
  const { init, opts, save } = fixture(t);
  init();
  save();
  for (const command of ['list', 'doctor']) {
    const r = spawnSync(process.execPath, [cli, command, '--json'], {
      ...opts, env: { ...opts.env, GIT_TRACE: '1', GIT_TRACE2: '1' },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stderr, '');
  }
});

test('invalid UTF-8 in metadata is counted and never silently repaired', t => {
  const { init, save, dir, diagnose, opts } = fixture(t);
  init();
  const file = join(dir, save().id + '.json');
  const data = readFileSync(file);
  data[data.indexOf('private-label')] = 255;
  writeFileSync(file, data);
  assert.deepEqual(diagnose('checkpoints').counts, { ...emptyCounts, invalidMetadata: 1 });
  assert.equal(spawnSync(process.execPath, [cli, 'list'], opts).status, 2);
  assert.deepEqual(readFileSync(file), data);
});

function withFault(opts, source, ...args) {
  const preload = join(opts.cwd, '.git', 'fault.cjs');
  writeFileSync(preload, source + "\nrequire('node:module').syncBuiltinESMExports();");
  return spawnSync(process.execPath, ['--require', preload, cli, ...args], opts);
}

test('partial checkpoint write leaves earlier saves usable', t => {
  const { init, save, dir, opts, diagnose } = fixture(t);
  init();
  const before = save();
  const r = withFault(opts, `
    const fs = require('node:fs');
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, data, options) => {
      if (typeof data === 'string' && data.startsWith('{"version":')) {
        write(file, data.slice(0, 5), options);
        throw new Error('write interrupted');
      }
      return write(file, data, options);
    };
  `, 'save');
  assert.equal(r.status, 2);
  assert.deepEqual(readdirSync(dir).filter(name => name !== 'save.guard'), [before.id + '.json']);
  assert.equal(diagnose().counts.valid, 1);
  save();
});

test('check refuses a successful but incomplete untracked scan', t => {
  const { init, save, opts } = fixture(t);
  init();
  save();
  const r = withFault(opts, `
    const cp = require('node:child_process');
    const spawn = cp.spawnSync;
    cp.spawnSync = (cmd, args, options) => {
      const result = spawn(cmd, args, options);
      if (cmd === 'git' && args.includes('--others')) result.stderr = Buffer.from('private-warning');
      return result;
    };
  `, 'check', '--json');
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.doesNotMatch(r.stderr, /private-warning/);
});

test('check detects index replacement between the two comparisons', t => {
  const { init, git, save, opts, cwd } = fixture(t);
  init();
  writeFileSync(join(cwd, 'a'), 'original');
  git('add', 'a');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
  save();
  const r = withFault(opts, `
    const cp = require('node:child_process');
    const write = require('node:fs').writeFileSync;
    for (const method of ['execFileSync', 'spawnSync']) {
      const run = cp[method];
      cp[method] = (cmd, args, options) => {
        const result = run(cmd, args, options);
        if (cmd === 'git' && args.includes('--cached')) {
          write('a', 'staged');
          cp.execFileSync('git', ['add', 'a']);
          write('a', 'original');
        }
        return result;
      };
    }
  `, 'check', '--json');
  assert.equal(git('show', ':a'), 'staged');
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
});

test('check tolerates an index format rewrite with identical staged contents', t => {
  const { init, git, save, opts, cwd } = fixture(t);
  init();
  writeFileSync(join(cwd, 'a'), 'original');
  git('add', 'a');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
  save();
  git('update-index', '--index-version', '2');
  const r = withFault(opts, `
    const cp = require('node:child_process');
    const run = cp.execFileSync;
    cp.execFileSync = (cmd, args, options) => {
      const result = run(cmd, args, options);
      if (cmd === 'git' && args.includes('--cached')) run('git', ['update-index', '--index-version', '4']);
      return result;
    };
  `, 'check', '--json');
  assert.equal(readFileSync(join(cwd, '.git', 'index')).readUInt32BE(4), 4);
  assert.equal(r.status, 0, r.stderr);
});

test('check refuses truncated Git path records without printing the partial path', t => {
  const { init, save, opts } = fixture(t);
  init();
  save();
  for (const flag of ['--name-status', '--others', '--stage']) {
    const r = withFault(opts, `
      const cp = require('node:child_process');
      const flag = ${JSON.stringify(flag)};
      for (const method of ['execFileSync', 'spawnSync']) {
        const run = cp[method];
        cp[method] = (cmd, args, opts) => {
          const result = run(cmd, args, opts);
          if (cmd !== 'git' || !args.includes(flag)) return result;
          const partial = Buffer.from((flag === '--name-status' ? 'M\\0' : flag === '--stage' ? 'H ' : '') + 'private-partial');
          return method === 'spawnSync' ? { ...result, stdout: partial } : partial;
        };
      }
    `, 'check', '--json');
    assert.equal(r.status, 2, flag);
    assert.equal(r.stdout, '');
    assert.doesNotMatch(r.stderr, /private-partial/);
  }
});

test('latest selection handles ties and validates unrelated records even with an explicit ID', t => {
  const { init, save, opts, dir } = fixture(t);
  init();
  const a = save(), b = save(), c = save();
  const put = p => writeFileSync(join(dir, p.id + '.json'), JSON.stringify(p));
  const check = (...args) => spawnSync(process.execPath, [cli, 'check', ...args, '--json'], opts);
  for (const p of [a, b, c]) put({ ...p, createdAt: a.createdAt });
  assert.equal(check().status, 2);
  assert.equal(JSON.parse(check(b.id).stdout).id, b.id);
  put({ ...c, createdAt: new Date(Date.parse(a.createdAt) + 1000).toISOString() });
  assert.equal(JSON.parse(check().stdout).id, c.id);
  put({ ...a, untracked: [null] });
  assert.equal(check(c.id).status, 2);
});

test('name-only and quiet skip overlap queries and keep Git subprocesses hidden', t => {
  const { init, git, save, cwd, opts } = fixture(t);
  init();
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(join(cwd, 'draft'), 'staged');
  git('add', 'draft');
  save();
  writeFileSync(join(cwd, 'draft'), 'edited');
  const probe = `
    const cp = require('node:child_process');
    for (const method of ['execFileSync', 'spawnSync']) {
      const run = cp[method];
      cp[method] = (cmd, args, opts) => {
        if (cmd === 'git' && (!opts.windowsHide || opts.shell || args.includes('--name-only'))) {
          throw new Error('Unexpected Git invocation');
        }
        return run(cmd, args, opts);
      };
    }
  `;
  const names = withFault(opts, probe, 'diff', '--name-only', '--json');
  assert.equal(names.status, 0, names.stderr);
  assert.deepEqual(JSON.parse(names.stdout), ['draft']);
  const quiet = withFault(opts, probe, 'check', '--quiet');
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stdout + quiet.stderr, '');
});

test('abrupt exit halfway through metadata leaves prior checkpoints readable and lock intact', t => {
  const { init, save, opts, dir, diagnose } = fixture(t);
  init();
  const before = save();
  const r = withFault(opts, `
    const fs = require('node:fs');
    const write = fs.writeFileSync;
    fs.writeFileSync = (fd, data, opts) => {
      if (typeof data === 'string' && data.startsWith('{"version":')) {
        write(fd, data.slice(0, 5), opts);
        process.exit(73);
      }
      return write(fd, data, opts);
    };
  `, 'save');
  assert.equal(r.status, 73);
  assert.equal(existsSync(join(dir, 'save.lock')), true);
  assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.json')), [before.id + '.json']);
  assert.equal(diagnose('save.lock').counts.valid, 1);
  assert.equal(spawnSync(process.execPath, [cli, 'diff', before.id], opts).status, 0);
  assert.equal(spawnSync(process.execPath, [cli, 'save'], opts).status, 2);
});

test('explicit comparisons survive interruption after linking metadata but before update-ref', t => {
  const { init, save, dir, opts, diagnose } = fixture(t);
  init();
  const old = save();
  const stopped = withFault(opts, `
    const cp = require('node:child_process');
    const run = cp.execFileSync;
    cp.execFileSync = (file, args, options) => {
      if (args.includes('update-ref')) process.exit(73);
      return run(file, args, options);
    };
  `, 'save');
  assert.equal(stopped.status, 73);
  const pending = readdirSync(dir).find(name => name.endsWith('.pending'));
  const id = pending.split('.')[0];
  assert.equal(diagnose('save.lock').counts.metadataOnly, 1);
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], opts).status;
  assert.equal(run('diff', old.id), 0);
  assert.equal(run('check', old.id), 0);
  for (const args of [['diff', id], ['diff', id.slice(8, 12)], ['diff', old.shortId],
    ['rollback', old.id, '--dry-run'], ['diff'], ['list'], ['save']]) {
    assert.equal(run(...args), 2);
  }
  const second = id.slice(0, -1) + ['0', '1', '2'].find(digit => !id.endsWith(digit) && !old.id.endsWith(digit));
  const extra = join(dir, second + '.json');
  writeFileSync(extra, readFileSync(join(dir, id + '.json'), 'utf8').replace(id, second));
  linkSync(extra, join(dir, second + '.pending'));
  assert.equal(run('diff', old.id), 2);
  unlinkSync(join(dir, second + '.pending'));
  unlinkSync(extra);
  const lock = join(dir, 'save.lock');
  unlinkSync(lock);
  assert.equal(run('diff', old.id), 2);
  writeFileSync(lock, '123');
  unlinkSync(join(dir, pending));
  writeFileSync(join(dir, pending), readFileSync(join(dir, id + '.json')));
  assert.equal(run('diff', old.id), 2);
});

test('overlap stops once the staged draft covers every changed path', t => {
  const { init, save, git, opts, cwd } = fixture(t);
  init();
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  const draft = join(cwd, 'draft.txt');
  writeFileSync(draft, 'staged');
  git('add', 'draft.txt');
  const { id } = save();
  writeFileSync(draft, 'edited');
  const result = withFault(opts, `
    const cp = require('node:child_process');
    const run = cp.execFileSync;
    let calls = 0;
    cp.execFileSync = (file, args, options) => {
      if (args.includes('--name-only') && ++calls > 1) throw new Error('redundant diff');
      return run(file, args, options);
    };
  `, 'diff', id, '--json');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).overlapPaths, ['draft.txt']);
});

test('save requests durable objects and references without changing repository config', t => {
  const { init, git, opts, diagnose } = fixture(t);
  init();
  git('config', 'core.fsync', '-all');
  git('config', 'core.fsyncMethod', 'writeout-only');
  const result = withFault(opts, `
    const cp = require('node:child_process');
    const run = cp.execFileSync;
    cp.execFileSync = (file, args, options) => {
      if (args.includes('stash') || args.includes('update-ref')) {
        if (!args.includes('core.fsync=all') || !args.includes('core.fsyncMethod=fsync')) {
          throw new Error('missing flush');
        }
      }
      return run(file, args, options);
    };
  `, 'save', '--json');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git('config', 'core.fsync'), '-all');
  assert.equal(git('config', 'core.fsyncMethod'), 'writeout-only');
  assert.equal(diagnose().counts.valid, 1);
});

test('Linux directory flush failure after publication reports uncertainty and keeps the checkpoint', {
  skip: process.platform !== 'linux',
}, t => {
  const { init, opts, diagnose } = fixture(t);
  init();
  const result = withFault(opts, `
    const fs = require('node:fs');
    const sync = fs.fsyncSync;
    fs.fsyncSync = fd => {
      if (fs.fstatSync(fd).isDirectory() && fs.readdirSync('.git/git-handoff').some(n => n.endsWith('.json'))) throw new Error('directory flush failed');
      sync(fd);
    };
  `, 'save', '--json');
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /doctor/);
  assert.equal(diagnose().counts.valid, 1);
});

for (const failure of ['pending', 'lock']) {
  test('report an uncertain save if cleanup fails after publication: ' + failure, t => {
    const { init, opts, diagnose } = fixture(t);
    init();
    const result = withFault(opts, `
      const fs = require('node:fs');
      const remove = fs.unlinkSync, sync = fs.fsyncSync;
      fs.unlinkSync = path => {
        if (path.endsWith('.${failure}')) throw new Error('cleanup failed');
        remove(path);
      };
      fs.fsyncSync = fd => {
        if ('${failure}' === 'lock' && fs.fstatSync(fd).isDirectory() && fs.readdirSync('.git/git-handoff').some(n => n.endsWith('.json'))) throw new Error('flush failed');
        sync(fd);
      };
    `, 'save', '--json');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /doctor/);
    assert.equal(diagnose(failure === 'lock' ? 'save.lock' : undefined).counts.valid, 1);
  });
}

test('flush the lock owner before starting snapshot work', t => {
  const { init, opts, dir, diagnose } = fixture(t);
  init();
  const result = withFault(opts, `
    const fs = require('node:fs');
    const write = fs.writeFileSync, sync = fs.fsyncSync;
    let lock;
    fs.writeFileSync = (fd, data, ...rest) => {
      if (data === String(process.pid)) lock = fd;
      else lock = undefined;
      return write(fd, data, ...rest);
    };
    fs.fsyncSync = fd => {
      if (fd === lock) throw new Error('lock sync failed');
      sync(fd);
    };
  `, 'save', '--json');
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.equal(existsSync(join(dir, 'save.lock')), false);
  assert.equal(diagnose().counts.valid, 0);
});

test('an interrupted Git response must not orphan a reference already created', t => {
  const { init, opts, diagnose, save } = fixture(t);
  init();
  const old = save();
  const result = withFault(opts, `
    const cp = require('node:child_process');
    const exec = cp.execFileSync;
    cp.execFileSync = (file, args, options) => {
      const output = exec(file, args, options);
      if (args.includes('update-ref')) throw new Error('lost response');
      return output;
    };
  `, 'save', '--json');
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.equal(diagnose().counts.valid, 2);
  assert.match(result.stderr, /doctor/);
  assert.equal(spawnSync(process.execPath, [cli, 'diff', old.id], opts).status, 0);
});

test('an unreadable ref inventory and failed cleanup still report an uncertain save', t => {
  const { init, opts, diagnose } = fixture(t);
  init();
  const result = withFault(opts, `
    const cp = require('node:child_process'), fs = require('node:fs');
    const exec = cp.execFileSync, spawn = cp.spawnSync, remove = fs.unlinkSync;
    let lost = false;
    cp.execFileSync = (file, args, options) => {
      const output = exec(file, args, options);
      if (args.includes('update-ref')) {
        lost = true;
        throw new Error('lost response');
      }
      return output;
    };
    cp.spawnSync = (file, args, options) => {
      if (lost && args.includes('for-each-ref')) throw new Error('inventory failed');
      return spawn(file, args, options);
    };
    fs.unlinkSync = path => {
      if (path.endsWith('.pending')) throw new Error('cleanup failed');
      remove(path);
    };
  `, 'save', '--json');
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /doctor/);
  assert.equal(diagnose().counts.valid, 1);
});

test('quiet comparison batches exact branch and paths into ten Git calls', t => {
  const { init, save, cwd, opts, git } = fixture(t);
  init();
  writeFileSync(join(cwd, 'tracked'), 'base');
  git('add', 'tracked');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'tracked');
  const old = save();
  git('tag', 'main');
  for (const path of ['H draft', 'Qhint', 'a b']) writeFileSync(join(cwd, path), 'x');
  // Windows temp paths can be 8.3 aliases. Aliases deliberately trigger a
  // separate checkout identity check; measure the actual repository root.
  const root = git('rev-parse', '--show-toplevel');
  const result = withFault({ ...opts, cwd: root }, `
    const cp = require('node:child_process');
    const calls = [];
    for (const api of ['execFileSync','spawnSync']) {
      const run = cp[api];
      cp[api] = (file, args, options) => {
        if (file === 'git') calls.push(args.slice(4).filter(x => /^(rev-parse|config|show-ref|ls-files|diff|for-each-ref|--others|--stage|--absolute-git-dir)$/.test(x)).join(' '));
        return run(file, args, options);
      };
    }
    process.on('exit', () => require('node:fs').writeSync(2, JSON.stringify(calls)));
  `, 'check', old.id, '--quiet');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(JSON.parse(result.stderr).length, 10, result.stderr);
  const delta = JSON.parse(execFileSync(process.execPath, [cli, 'diff', old.id, '--json'], opts));
  assert.deepEqual(delta.addedUntracked.sort(), ['H draft', 'Qhint', 'a b']);
});

test('check rejects an index change during the untracked walk', t => {
  const { init, save, opts, cwd } = fixture(t);
  init();
  save();
  writeFileSync(join(cwd, 'late'), 'new');
  const result = withFault(opts, `
    const cp = require('node:child_process'), spawn = cp.spawnSync;
    cp.spawnSync = (file, args, options) => {
      const r = spawn(file, args, options);
      if (args.includes('--others')) cp.execFileSync('git', ['add', 'late']);
      return r;
    };
  `, 'check', '--quiet');
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
});

test('check revalidates references after the first index read', t => {
  const { init, save, opts, git } = fixture(t);
  init();
  const { id, oid } = save();
  const result = withFault(opts, `
    const cp = require('node:child_process');
    const run = cp.execFileSync;
    cp.execFileSync = (cmd, args, options) => {
      const result = run(cmd, args, options);
      if (args.includes('--stage')) run('git', ['update-ref', '-d', 'refs/git-handoff/${id}', '${oid}'], options);
      return result;
    };
  `, 'check', id, '--quiet');
  assert.equal(git('for-each-ref', 'refs/git-handoff'), '');
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
});

test('comparison falls back to separate scans only when combined output exceeds the buffer', t => {
  const { init, save, opts, cwd } = fixture(t);
  init();
  save();
  writeFileSync(join(cwd, 'visible'), 'new');
  const r = withFault(opts, `
    const cp = require('node:child_process'), spawn = cp.spawnSync;
    cp.spawnSync = (file, args, options) => {
      if (args.includes('--others') && args.includes('--stage')) {
        return { error: Object.assign(new Error(), { code: 'ENOBUFS' }) };
      }
      return spawn(file, args, options);
    };
  `, 'diff', '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).addedUntracked, ['visible']);
});

test('combined inventory requires the exact branch even with an identical tag', t => {
  const { init, save, git, opts } = fixture(t);
  init();
  save();
  git('tag', 'main');
  const result = withFault(opts, `
    const cp = require('node:child_process'), spawn = cp.spawnSync;
    cp.spawnSync = (file, args, options) => {
      const r = spawn(file, args, options);
      if (args.includes('for-each-ref')) r.stdout = Buffer.from(r.stdout.toString().replace('refs/heads/main', 'refs/heads/main-2'));
      return r;
    };
  `, 'check', '--quiet');
  assert.equal(result.status, 2);
});

test('split index dependencies are checked again after untracked discovery', t => {
  const { init, save, git, opts, cwd } = fixture(t);
  init();
  save();
  writeFileSync(join(cwd, 'shared'), 'stage');
  git('add', 'shared');
  git('update-index', '--split-index');
  const result = withFault(opts, `
    const cp = require('node:child_process'), spawn = cp.spawnSync, fs = require('node:fs');
    cp.spawnSync = (file, args, options) => {
      const r = spawn(file, args, options);
      if (args.includes('--others')) {
        for (const n of fs.readdirSync('.git')) if (n.startsWith('sharedindex.')) fs.renameSync('.git/'+n,'.git/old-'+n);
      }
      return r;
    };
  `, 'check', '--quiet');
  assert.equal(result.status, 2);
});

test('a killed reader under the system lock permits a fresh save without touching the older point', t => {
  const { init, save, dir, opts, diagnose } = fixture(t);
  init();
  const original = save();
  const dead = withFault(opts, `
    const cp = require('node:child_process');
    const run = cp.spawnSync;
    cp.spawnSync = (cmd, args, options) => {
      if (args.includes('for-each-ref')) process.exit(73);
      return run(cmd, args, options);
    };
  `, 'save');
  assert.equal(dead.status, 73);
  assert.equal(existsSync(join(dir, 'save.lock')), true);
  if (!existsSync(join(dir, 'save.guard'))) {
    assert.equal(spawnSync(process.execPath, [cli, 'save'], opts).status, 2);
    return;
  }
  const retry = spawnSync(process.execPath, [cli, 'save', '--json'], opts);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(retry.stderr, '');
  assert.notEqual(JSON.parse(retry.stdout).id, original.id);
  assert.equal(diagnose().counts.valid, 2);
});

test('doctor examines guard metadata without acquiring the lock or disturbing records', t => {
  const { init, save, diagnose, dir, opts, git } = fixture(t);
  init();
  save();
  const guard = join(dir, 'save.guard');
  const usesGuard = existsSync(guard);
  const journal = guard + '-journal';
  const link = join(dir, 'private-link');
  const refs = git('show-ref');
  const snapshot = () => readdirSync(dir).map(name => [name, readFileSync(join(dir, name))]);
  function blocked(reason) {
    const before = snapshot();
    const r = spawnSync(process.execPath, [cli, 'doctor', '--json'], opts);
    assert.equal(r.status, 2, r.stdout);
    const report = JSON.parse(r.stdout);
    const lock = report.checks.find(c => c.name === 'save.lock');
    assert.equal(report.ok, false);
    assert.equal(lock.ok, false);
    assert.equal(lock.reason, reason);
    assert.match(lock.message, /save\.guard/);
    assert.doesNotMatch(r.stdout + r.stderr, /private-|handoff doctor /);
    assert.equal(report.checks.find(c => c.name === 'checkpoints').counts.valid, 1);
    assert.deepEqual(snapshot(), before);
    assert.equal(git('show-ref'), refs);
  }
  writeFileSync(guard, 'private-broken');
  blocked('INVALID_GUARD');
  writeFileSync(guard, '');
  diagnose();
  linkSync(guard, link);
  blocked('INVALID_GUARD');
  unlinkSync(link);
  writeFileSync(journal, 'private-draft');
  blocked('GUARD_SIDECAR');
  assert.equal(spawnSync(process.execPath, [cli, 'save'], opts).status, 2);
  unlinkSync(guard);
  if (usesGuard) blocked('GUARD_SIDECAR');
  else diagnose();
  unlinkSync(journal);
  diagnose();
  assert.equal(existsSync(guard), false);
  save();
  assert.equal(diagnose().counts.valid, 2);
});

test('a nonempty system guard stays untouched and blocks save', t => {
  const { init, save, dir, opts } = fixture(t);
  init();
  save();
  const file = join(dir, 'save.guard');
  writeFileSync(file, 'foreign contents');
  for (const lang of ['zh', 'en']) {
    const result = spawnSync(process.execPath, [cli, 'save', '--lang', lang], opts);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /handoff doctor/);
    assert.doesNotMatch(result.stderr, /foreign contents/);
  }
  assert.equal(readFileSync(file, 'utf8'), 'foreign contents');
});

test('a live writer keeps exclusion even if a new file replaces the guard', async t => {
  const { init, save, dir, opts, diagnose } = fixture(t);
  init();
  save();
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const preload = join(dir, 'pause.cjs');
  writeFileSync(preload, `
    const cp = require('node:child_process'), fs = require('node:fs');
    const spawn = cp.spawnSync;
    cp.spawnSync = (cmd, args, opts) => {
      if (args.includes('for-each-ref')) {
        fs.writeSync(3, 'held');
        const wait = new Int32Array(new SharedArrayBuffer(4));
        const deadline = Date.now() + 30000;
        while (!fs.existsSync('.git/git-handoff/continue-test')) {
          if (Date.now() > deadline) process.exit(72);
          Atomics.wait(wait, 0, 0, 20);
        }
      }
      return spawn(cmd, args, opts);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const child = spawn(process.execPath, ['--require', preload, cli, 'save'], {
    ...opts, stdio: ['ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const closed = once(child, 'close');
  try {
    await once(child.stdio[3], 'data', { signal: AbortSignal.timeout(15000) });
    const retry = () => spawnSync(process.execPath, [cli, 'save'], opts).status;
    assert.equal(retry(), 2);
    const guard = join(dir, 'save.guard');
    if (existsSync(guard)) {
      try { renameSync(guard, guard + '.moved'); }
      catch (e) { if (!['EPERM','EBUSY','EACCES'].includes(e.code)) throw e; }
      assert.equal(retry(), 2);
    }
    assert.equal(readFileSync(join(dir, 'save.lock'), 'utf8'), String(child.pid));
    writeFileSync(join(dir, 'continue-test'), 'resume');
    assert.equal((await closed)[0], 0);
    assert.equal(diagnose().counts.valid, 2);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await closed;
  }
});

test('reading marker cleanup failure keeps the save lock detectable', t => {
  const { init, opts, diagnose, dir, save } = fixture(t);
  init();
  save();
  if (!existsSync(join(dir, 'save.guard'))) return;
  const r = withFault(opts, `
    const fs = require('node:fs'), remove = fs.unlinkSync;
    fs.unlinkSync = path => {
      if (path.includes('save.reading')) throw new Error('busy');
      return remove(path);
    };
  `, 'save');
  assert.equal(r.status, 2);
  assert.equal(diagnose('save.lock').counts.valid, 1);
});

test('a runtime without SQLite uses exclusive creation and never reclaims old locks', t => {
  const { init, opts, dir } = fixture(t);
  init();
  const run = (command = 'save') => spawnSync(process.execPath, [cli, command, '--json'], {
    ...opts, env: { ...opts.env, NODE_OPTIONS: '--no-experimental-sqlite' },
  });
  if (!process.allowedNodeEnvironmentFlags.has('--no-experimental-sqlite')) return;
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(existsSync(join(dir, 'save.guard')), false);
  const journal = join(dir, 'save.guard-journal');
  writeFileSync(journal, 'private-draft');
  const report = run('doctor');
  const saved = run();
  assert.equal(saved.status, 0);
  assert.equal(report.status, 0, report.stdout);
  assert.equal(existsSync(join(dir, 'save.guard')), false);
  writeFileSync(join(dir, 'save.guard'), '');
  assert.equal(run('doctor').status, 2);
  assert.equal(run().status, 2);
  assert.equal(readFileSync(journal, 'utf8'), 'private-draft');
  unlinkSync(journal);
  const lock = join(dir, 'save.lock');
  writeFileSync(lock, '123');
  assert.equal(run().status, 2);
  assert.equal(readFileSync(lock, 'utf8'), '123');
});

function saveWithSnapshotFault(opts, mode) {
  return withFault(opts, `
    const cp = require('node:child_process'), original = cp.execFileSync;
    let calls = 0;
    cp.execFileSync = (cmd, args, options) => {
      if (args.includes('stash') && args.includes('create')) {
        const mode = '${mode}';
        require('node:fs').writeFileSync('.git/count', String(++calls));
        if (mode === 'switch' && calls === 2) original(cmd, ['switch', '-q', '-c', 'other'], options);
        if (mode === 'untracked' && calls === 2) require('node:fs').writeFileSync('new.txt', 'new');
        if (!['transient', 'switch', 'untracked'].includes(mode) || calls === 1) {
          throw Object.assign(new Error('private error'), {
            status: mode === 'other' ? 128 : 1, signal: mode === 'signal' ? 'SIGTERM' : null,
            stderr: Buffer.from(mode === 'stderr' ? 'private error' : ''),
            stdout: Buffer.from(mode === 'stdout' ? 'partial' : '')
          });
        }
      }
      return original(cmd, args, options);
    };
  `, 'save', '--json');
}

test('stash create retries only a silent exit 1, once and before publication', t => {
  const { init, opts, diagnose, git, dir } = fixture(t);
  init();
  const before = git('rev-parse', 'HEAD');
  for (const mode of ['persistent', 'stderr', 'stdout', 'other', 'signal', 'switch', 'transient']) {
    const result = saveWithSnapshotFault(opts, mode);
    if (mode === 'switch') {
      assert.match(result.stderr, /Repository changed/);
      assert.equal(git('branch', '--show-current'), 'other');
    }
    const success = mode === 'transient';
    assert.equal(result.status, success ? 0 : 2, mode);
    assert.equal(readFileSync(join(opts.cwd, '.git/count'), 'utf8'), success || mode === 'persistent' || mode === 'switch' ? '2' : '1', mode);
    assert.doesNotMatch(result.stderr, /private error|partial/);
    if (success) assert.equal(JSON.parse(result.stdout).oid, before.trim());
    else assert.equal(result.stdout, '');
    assert.equal(diagnose().counts.valid, success ? 1 : 0);
    assert.ok(!existsSync(join(dir, 'save.lock')));
    assert.equal(git('rev-parse', 'HEAD'), before);
    assert.equal(git('stash', 'list'), '');
  }
});

test('required Git clean filter preserves separate layers and its failure stops publication', t => {
  const { init, cwd, git, opts, diagnose, dir } = fixture(t);
  init();
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('config', 'filter.handoff.required', 'true');
  git('config', 'filter.handoff.clean', 'node .git/filter.cjs');
  git('config', 'filter.handoff.smudge', 'cat');
  const filter = join(cwd, '.git', 'filter.cjs');
  writeFileSync(filter, "process.stdout.write(require('node:fs').readFileSync(0, 'utf8').toUpperCase())");
  writeFileSync(join(cwd, '.gitattributes'), 'draft.txt filter=handoff\n');
  const file = join(cwd, 'draft.txt');
  writeFileSync(file, 'base');
  git('add', '--', '.gitattributes', 'draft.txt');
  git('commit', '-qm', 'filtered');
  writeFileSync(file, 'staged');
  git('add', '--', 'draft.txt');
  writeFileSync(file, 'working');
  const state = () => [git('rev-parse', 'HEAD'), git('ls-files', '--stage', '-z'),
    git('stash', 'list', '--format=%H'), readFileSync(file, 'utf8')];
  const before = state();
  const result = saveWithSnapshotFault(opts, 'transient');
  assert.equal(result.status, 0, result.stderr);
  const point = JSON.parse(result.stdout);
  assert.equal(git('show', point.indexOid + ':draft.txt'), 'STAGED');
  assert.equal(git('show', point.oid + ':draft.txt'), 'WORKING');
  assert.deepEqual(state(), before);
  writeFileSync(filter, "console.error('private-filter-error'); process.exit(1)");
  const failure = spawnSync(process.execPath, [cli, 'save', '--json'], opts);
  assert.equal(failure.status, 2);
  assert.equal(failure.stdout, '');
  assert.doesNotMatch(failure.stderr, /private-filter-error|draft\.txt/);
  assert.deepEqual(state(), before);
  assert.ok(!existsSync(join(dir, 'save.lock')));
  assert.equal(diagnose().counts.valid, 1);
});

test('slow interactive save reports work during blocking Git and clears before returning', t => {
  const { init, opts, diagnose } = fixture(t);
  init();
  const run = (...args) => slowSave(cli, opts, args);
  const ok = run('private-label', '--lang', 'en');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stderr, /2\/4.*snapshot.*\ds/);
  assert.match(ok.stderr, /\r +\r$/);
  assert.doesNotMatch(ok.stderr, /private-label/);
  const failed = run('fail', '--lang', 'zh');
  assert.equal(failed.status, 2);
  assert.match(failed.stderr, /2\/4.*快照/);
  assert.match(failed.stderr, /\r +\r[^\r]+/);
  assert.equal(failed.stdout, '');
  const json = run('--json');
  assert.equal(json.attempted, false);
  assert.equal(json.status, 0);
  assert.equal(json.stderr, '');
  assert.ok(JSON.parse(json.stdout).id);
  assert.equal(diagnose().counts.valid, 2);
  const error = run('fail', '--json');
  assert.equal(error.attempted, false);
  assert.equal(error.status, 2);
  assert.equal(error.stdout, '');
  assert.equal(typeof JSON.parse(error.stderr).error, 'string');

  const cases = [
    { pipe: 'stdin' }, { pipe: 'stdout' }, { pipe: 'stderr' }, { columns: 39 },
    { ci: '1' }, { term: 'dumb' }, { unavailable: true },
  ];
  for (const [index, config] of cases.entries()) {
    const result = slowSave(cli, opts, ['--lang', 'en'], config);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.attempted, !!config.unavailable);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /^Saved  [a-f0-9]+/);
    assert.doesNotMatch(result.stdout, /\r(?!\n)|\x1b|\[[#-]+\]|\d\/4|\b\d+s\b/);
    assert.equal(diagnose().counts.valid, 3 + index);
  }
});

test('snapshot retry preserves personal stash and rejects a changing untracked list', t => {
  const { init, opts, cwd, git, diagnose } = fixture(t);
  init();
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  const file = join(cwd, 'draft.txt');
  const extra = join(cwd, 'private.txt');
  writeFileSync(file, 'personal');
  git('add', 'draft.txt');
  git('stash', 'push', '-qm', 'personal');
  writeFileSync(file, 'staged');
  git('add', 'draft.txt');
  writeFileSync(file, 'working');
  writeFileSync(extra, 'private');
  const state = () => [git('rev-parse', 'HEAD'), git('ls-files', '--stage', '-z'),
    git('stash', 'list', '--format=%H'), readFileSync(file), readFileSync(extra)];
  const before = state();
  assert.equal(git('stash', 'list', '--format=%H').split('\n').filter(Boolean).length, 1);
  const attempts = () => readFileSync(join(cwd, '.git/count'), 'utf8');
  const ok = saveWithSnapshotFault(opts, 'transient');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(attempts(), '2');
  const point = JSON.parse(ok.stdout);
  assert.equal(git('show', point.indexOid + ':draft.txt'), 'staged');
  assert.equal(git('show', point.oid + ':draft.txt'), 'working');
  assert.deepEqual(point.untracked, ['private.txt']);
  assert.deepEqual(state(), before);
  const refs = git('for-each-ref', 'refs/git-handoff/');
  unlinkSync(join(cwd, '.git/count'));
  const fail = saveWithSnapshotFault(opts, 'untracked');
  assert.equal(attempts(), '2');
  assert.equal(fail.status, 2);
  assert.match(JSON.parse(fail.stderr).error, /Repository changed/);
  assert.equal(fail.stdout, '');
  assert.equal(readFileSync(join(cwd, 'new.txt'), 'utf8'), 'new');
  assert.deepEqual(state(), before);
  assert.equal(git('for-each-ref', 'refs/git-handoff/'), refs);
  assert.equal(diagnose().counts.valid, 1);
});

test('doctor preserves a lock alongside an invalid guard and reports a failed recheck', t => {
  const { init, opts, save, dir, git } = fixture(t);
  init();
  save();
  const refs = git('for-each-ref', 'refs/git-handoff/');
  writeFileSync(join(dir, 'save.lock'), 'private-lock');
  writeFileSync(join(dir, 'save.guard'), 'private-guard');
  for (const reason of ['INVALID_GUARD', 'INSPECTION_FAILED']) {
    const result = withFault(opts, reason === 'INVALID_GUARD' ? '' : `
      const fs = require('node:fs'), stat = fs.lstatSync;
      let calls = 0;
      fs.lstatSync = (file, ...args) => {
        if (require('node:path').basename(file) === 'save.guard' && ++calls === 2) throw Error('private-error');
        return stat(file, ...args);
      };
    `, 'doctor', '--json');
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stdout + result.stderr, /private-/);
    assert.equal(result.stderr, '');
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, false);
    const lock = report.checks.find(c => c.name === 'save.lock');
    assert.equal(lock.ok, false);
    assert.equal(lock.reason, reason);
    assert.equal(readFileSync(join(dir, 'save.lock'), 'utf8'), 'private-lock');
    assert.equal(readFileSync(join(dir, 'save.guard'), 'utf8'), 'private-guard');
    assert.equal(git('for-each-ref', 'refs/git-handoff/'), refs);
  }
});
