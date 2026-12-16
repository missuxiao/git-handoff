import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveCheckpoint, save, shortId, withShortIds } from '../dist/src/core/checkpoint.js';

test('short IDs use the shortest unique prefix of at least four digits', () => {
  const ids = ['abcd0', 'abcd1', 'abce', 'abcd100000000001'].map(s => 'deadbeef' + s.padEnd(16, '0'));
  const points = Object.freeze(ids.map(id => Object.freeze({ id })));
  assert.deepEqual(withShortIds(points), points.map(p => ({ ...p, shortId: shortId(p.id, points) })));
  assert.deepEqual(ids.map(id => shortId(id, points)), ['abcd0', ids[1].slice(8), 'abce', ids[3].slice(8)]);
});

test('ID prefixes must uniquely select a worktree record before branch filtering', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'short-id-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  // This test file runs in its own Node test process, including the core calls.
  for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_CONFIG_GLOBAL = join(cwd, 'absent-config');
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('commit', '-qm', 'base', '--allow-empty');
  const a = await save(cwd);
  const prefix = a.id.slice(8, 12);
  assert.equal((await resolveCheckpoint(cwd, prefix.toUpperCase())).id, a.id);
  for (const id of ['', prefix.slice(0, 3), 'HEAD', '../ab', a.id.slice(0, 17), a.id.slice(0, 23), `${a.id}0`]) {
    await assert.rejects(resolveCheckpoint(cwd, id), /Invalid checkpoint ID/);
  }
  const unknown = prefix === 'abcd' ? '1234' : 'abcd';
  await assert.rejects(resolveCheckpoint(cwd, unknown), /No matching checkpoint/);
  git('switch', '-qc', 'other');
  const b = await save(cwd);
  // Create a cross-branch collision deterministically instead of relying on random IDs.
  const suffix = ['a', 'b', 'c'].find(c => c !== a.id[12] && c !== b.id[12]);
  const sibling = { ...b, id: a.id.slice(0, 12) + suffix + a.id.slice(13) };
  git('update-ref', `refs/git-handoff/${sibling.id}`, sibling.oid, '');
  writeFileSync(join(cwd, '.git', 'git-handoff', `${sibling.id}.json`), JSON.stringify(sibling));
  git('switch', '-q', 'main');
  await assert.rejects(resolveCheckpoint(cwd, prefix), /Ambiguous checkpoint ID/);
  git('switch', '-q', 'other');
  await assert.rejects(resolveCheckpoint(cwd, a.id), /No matching checkpoint/);
  const unique = shortId(a.id, [a, b, sibling]);
  git('switch', '-q', 'main');
  assert.equal((await resolveCheckpoint(cwd, unique.toUpperCase())).id, a.id);
  assert.equal((await resolveCheckpoint(cwd, a.id.toUpperCase())).id, a.id);
  assert.equal((await resolveCheckpoint(cwd)).id, a.id);
});
