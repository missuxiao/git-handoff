import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

// Only install the exact published packages. The caller supplies both tarballs.
const releases = [
  ['0.2.0-alpha.10', '51a2844f1e2cd1db9af54319162c4b335914bca407864278c375f26f662f8f01'],
  ['0.2.0-alpha.11', '48b43cc09ddbf23fa42126a175bf157499e5c000ee4ec76f53555cf010b816fe'],
];
const temp = mkdtempSync(join(tmpdir(), 'handoff upgrade '));
const repo = join(temp, 'repo');
const vault = join(temp, 'old vault');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(git_|npm_config_|path$|gh_token$|github_token$)/i.test(key)));
Object.assign(env, {
  PATH: join(temp, 'node_modules', '.bin') + delimiter + process.env.PATH,
  GIT_CONFIG_GLOBAL: join(temp, 'empty'), GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: temp, GIT_OPTIONAL_LOCKS: '0',
  npm_config_cache: join(temp, 'cache'), npm_config_userconfig: join(temp, 'npmrc'),
  npm_config_update_notifier: 'false',
});
function run(cwd, command, args, status = 0) {
  const r = spawnSync(command, args, { cwd, env, windowsHide: true, encoding: 'utf8' });
  assert.equal(r.status, status, r.error?.message ?? r.stderr);
  if (status === 2) {
    assert.equal(r.stdout, '');
    assert.equal(typeof JSON.parse(r.stderr).error, 'string');
    return;
  }
  return r.stdout;
}
const npm = process.platform === 'win32'
  ? [process.execPath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')] : ['npm'];
function installCandidate() {
  // A separate prefix prevents reuse of an installed release with the same version.
  const dir = join(temp, 'candidate');
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), '{"private":true}');
  const [pack] = JSON.parse(run(process.cwd(), npm[0], [...npm.slice(1), 'pack', '--offline',
    '--ignore-scripts', '--json', '--pack-destination', dir]));
  run(dir, npm[0], [...npm.slice(1), 'install', '--offline', '--ignore-scripts', '--no-audit',
    '--no-fund', './' + pack.filename]);
  candidate = join(dir, 'node_modules', 'git-handoff', 'dist', 'bin', 'cli.js');
  assert.equal(run(repo, process.execPath, [candidate, '--version']).trim(), pack.version);
  console.log('Installed candidate', pack.version);
}
function install([version, digest]) {
  const name = 'git-handoff-' + version + '.tgz';
  const bytes = readFileSync(resolve(process.argv[2], name));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest);
  writeFileSync(join(temp, name), bytes);
  run(temp, npm[0], [...npm.slice(1), 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', './' + name]);
  assert.equal(git('handoff', '--version').trim(), version);
  console.log('Installed and verified', version);
}
const git = (...args) => run(repo, 'git', args);
let candidate;
const json = (cwd, ...args) => JSON.parse(candidate
  ? run(cwd, process.execPath, [candidate, ...args, '--json'])
  : run(cwd, 'git', ['handoff', ...args, '--json']));
const local = (...args) => json(repo, ...args);
const read = path => readFileSync(path, 'utf8');
const write = value => writeFileSync(join(repo, 'draft.txt'), value);
const large = Buffer.alloc(1024 * 1024, 65);
const largePath = join(repo, 'large.bin');
const originals = new Map();
function remember(file) {
  originals.set(file, readFileSync(file));
}
function rememberPoint(point) {
  remember(join(repo, '.git', 'git-handoff', point.id + '.json'));
}
const state = () => [git('rev-parse', 'HEAD'), git('symbolic-ref', 'HEAD'), git('ls-files', '--stage', '-z'),
  git('stash', 'list', '--format=%H'), read(join(repo, 'draft.txt')), read(join(repo, 'private.txt')), readFileSync(largePath)];

function publish(cwd, target, ...args) {
  const preview = json(cwd, ...args);
  assert.ok(preview.dryRun && preview.token && !existsSync(target));
  const result = json(cwd, ...args, '--confirm', preview.token);
  assert.equal(result.verified, true);
  return result;
}
function exportBoth(id, folder, digest, phase) {
  const receipts = [];
  const source = [id, '--vault', folder, '--expect', digest];
  assert.equal(json(temp, 'verify', ...source).verified, true);
  for (const layer of ['working', 'staged']) {
    const out = join(temp, phase + ' ' + layer);
    const copy = publish(temp, out, 'recover', ...source, '--layer', layer, '--tree', '--out', out);
    receipts.push([out, copy.receiptSha256]);
    assert.equal(read(join(out, 'draft.txt')), layer);
    assert.deepEqual(readFileSync(join(out, 'large.bin')), large);
    assert.ok(!existsSync(join(out, 'private.txt')));
    assert.equal(json(temp, 'audit', '--out', out, '--expect', copy.receiptSha256).verified, true);
  }
  return receipts;
}
function verifyReader(points, receipts) {
  for (const point of points) {
    const diff = local('diff', point.id);
    assert.equal(diff.id, point.id);
    assert.deepEqual([diff.working, diff.staged], [[], []]);
  }
  for (const [out, digest] of receipts) {
    assert.equal(json(temp, 'audit', '--out', out, '--expect', digest).verified, true);
  }
}
try {
  mkdirSync(repo);
  writeFileSync(join(temp, 'package.json'), '{"private":true}');
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  write('base');
  git('add', '--', 'draft.txt');
  git('commit', '-qm', 'base');
  write('personal');
  git('stash', 'push', '-qm', 'keep');
  writeFileSync(largePath, large);
  git('add', '--', 'large.bin');
  write('staged');
  git('add', '--', 'draft.txt');
  write('working');
  writeFileSync(join(repo, 'private.txt'), 'private');
  const before = state();
  install(releases[0]);
  const v1 = local('save', 'old');
  rememberPoint(v1);
  const v2 = local('save', 'scoped', '--scope', 'draft.txt');
  rememberPoint(v2);
  assert.deepEqual([v1.version, v2.version], [1, 2]);
  const unscoped = join(temp, 'unscoped vault');
  const first = publish(repo, unscoped, 'backup', v1.id, '--vault', unscoped);
  remember(join(unscoped, 'point-' + v1.id + '.json'));
  const old = publish(repo, vault, 'backup', v2.id, '--vault', vault);
  const manifest = join(vault, 'point-' + v2.id + '.json');
  remember(manifest);
  assert.deepEqual(state(), before);
  install(releases[1]);
  for (const point of [v1, v2]) {
    assert.deepEqual(local('diff', point.id).working, []);
    local('check', point.id);
  }
  run(repo, 'git', ['handoff', 'check', 'not-an-id', '--json'], 2);
  const oldReceipts = exportBoth(v2.id, vault, old.sha256, 'old');
  const fresh = local('save', 'new', '--scope', 'draft.txt');
  rememberPoint(fresh);
  const folder = join(temp, 'new vault');
  const backup = publish(repo, folder, 'backup', fresh.id, '--vault', folder);
  remember(join(folder, 'point-' + fresh.id + '.json'));
  const freshReceipts = exportBoth(fresh.id, folder, backup.sha256, 'new');
  assert.deepEqual(state(), before);
  installCandidate();
  verifyReader([v1, v2, fresh], [...oldReceipts, ...freshReceipts]);
  exportBoth(v1.id, unscoped, first.sha256, 'candidate-unscoped');
  exportBoth(v2.id, vault, old.sha256, 'candidate-old');
  exportBoth(fresh.id, folder, backup.sha256, 'candidate-new');

  // Reverse direction within the frozen formats. The candidate and public
  // release can share a version string, so switch back to the separate prefix.
  const plain = local('save', 'candidate');
  rememberPoint(plain);
  const scoped = local('save', 'candidate scoped', '--scope', 'draft.txt');
  rememberPoint(scoped);
  assert.deepEqual([plain.version, scoped.version], [1, 2]);
  const plainVault = join(temp, 'candidate unscoped vault');
  const plainBackup = publish(repo, plainVault, 'backup', plain.id, '--vault', plainVault);
  remember(join(plainVault, 'point-' + plain.id + '.json'));
  const currentVault = join(temp, 'candidate vault');
  const current = publish(repo, currentVault, 'backup', scoped.id, '--vault', currentVault);
  const currentManifest = join(currentVault, 'point-' + scoped.id + '.json');
  remember(currentManifest);
  const candidateReceipts = exportBoth(scoped.id, currentVault, current.sha256, 'candidate-created');
  assert.deepEqual(state(), before);

  candidate = undefined;
  assert.equal(git('handoff', '--version').trim(), releases[1][0]);
  verifyReader([plain, scoped], candidateReceipts);
  assert.deepEqual(local('check', scoped.id).scopes, ['draft.txt']);
  exportBoth(plain.id, plainVault, plainBackup.sha256, 'public-unscoped');
  exportBoth(scoped.id, currentVault, current.sha256, 'public-reader');
  for (const [file, original] of originals) assert.deepEqual(readFileSync(file), original);
  assert.deepEqual(state(), before);
  console.log('PASS bidirectional v1/v2, old and new backup, offline staged and working exports, audit, original state');
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
}
