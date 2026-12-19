import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { validateSnapshot, verifyBlob, MAX_FILE } from '../dist/src/core/snapshot.js';

const entry = { path: 'src/a.txt', bytes: 3, mode: '100644', blobOid: '1'.repeat(40) };
const point = {
  id: 'a'.repeat(24), head: 'b'.repeat(40), createdAt: '2026-12-18T04:00:00.000Z',
  working: [entry], staged: [entry],
};

test('a portable snapshot contains only bounded ordinary-file records and canonical identity', () => {
  assert.deepEqual(validateSnapshot(point), point);
  for (const extra of [
    { head: 'HEAD' }, { id: 'cccc' }, { createdAt: 'yesterday' }, { worktree: '/secret' },
    { working: {} }, { staged: null }, { working: [null] },
    ...[{ mode: '120000' }, { bytes: MAX_FILE + 1 }, { bytes: -1 }, { bytes: 2.5 },
      { blobOid: '0'.repeat(64) }, { extra: 0 }, { bytes: 1 }].map(v => ({ working: [{ ...entry, ...v }] })),
  ]) assert.throws(() => validateSnapshot({ ...point, ...extra }));
});

test('portable paths reject traversal, reserved names, Unicode and file/directory collisions', () => {
  const check = (...paths) => validateSnapshot({ ...point, working: paths.map(path => ({ ...entry, path })) });
  for (const bad of ['', '.', '..', 'src/../a', 'a//b', 'a/', '/a', '\\root', 'C:/a', 'a:b',
    '.git/HEAD', 'src/.Git', 'Git~1/config', 'a\u0000x', '\u202eevil', 'a\n', 'name.', 'a ',
    'con', 'aux.txt', 'COM¹', 'lpt1', 'NUL .dat', 'CONOUT$', 'bad\ud800', '.handoff-incomplete']) {
    assert.throws(() => check(bad), JSON.stringify(bad));
  }
  for (const paths of [['x', 'x'], ['a', 'a/b'], ['a/b', 'A'], ['A/b', 'a/c'], ['é', 'e\u0301'], ['foo', 'FOO']]) {
    assert.throws(() => check(...paths));
  }
  assert.doesNotThrow(() => check('草稿 [1].bin', 'a/b', 'a/c', 'a/.gitignore', 'git-handoff'));
});

test('Git content check uses the actual object format, size and binary bytes', () => {
  const data = Buffer.from([0, 1, 255]);
  for (const algo of ['sha1', 'sha256']) {
    const blobOid = createHash(algo).update('blob 3\0').update(data).digest('hex');
    verifyBlob({ ...entry, blobOid }, data);
    assert.throws(() => verifyBlob({ ...entry, blobOid }, Buffer.from([0, 2, 255])), /integrity/);
    assert.throws(() => verifyBlob({ ...entry, blobOid, bytes: 4 }, data), /integrity/);
  }
});

test('a compact manifest cannot expand to unbounded empty output directories', () => {
  const working = Array.from({ length: 501 }, (_, i) => ({ ...entry, path: 'd' + i + '/d'.repeat(40) + '/x' }));
  assert.throws(() => validateSnapshot({ ...point, working }), /directories/);
});
