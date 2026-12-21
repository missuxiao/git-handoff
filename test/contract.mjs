import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
function fields(value, spec) {
  for (const [type, keys] of Object.entries(spec)) {
    for (const key of keys.split(' ')) {
      assert.equal(Array.isArray(value[key]) ? 'array' : typeof value[key], type, key);
    }
  }
}

// Public JSON may gain fields. Stored versioned records must remain readable
// by the strict readers of this generation.
export function contract({ repo, saved, delta, report, vault, out, copy }) {
  fields(saved, { string: 'id shortId label createdAt head branch worktree oid indexOid', array: 'untracked scopes' });
  assert.match(saved.id, /^[0-9a-f]{24}$/);
  assert.equal(saved.version, 2);
  const stored = read(join(repo, '.git', 'git-handoff', saved.id + '.json'));
  const keys = ['version', 'id', 'label', 'createdAt', 'head', 'branch', 'worktree', 'oid', 'indexOid', 'untracked', 'scopes'];
  assert.deepEqual(stored, Object.fromEntries(keys.map(key => [key, saved[key]])));
  fields(delta, { string: 'id shortId label', array: 'staged working addedUntracked removedUntracked' });
  assert.equal(delta.working[0].status, 'M');
  fields(report, { string: 'id shortId label', boolean: 'ok overLimit', number: 'files maxFiles',
    array: 'protectedPaths scopes outOfScopePaths' });
  assert.equal(report.ok, false);
  const manifest = read(join(vault, 'point-' + saved.id + '.json'));
  assert.equal(manifest.version, 1);
  fields(manifest, { string: 'sha256', array: 'hashes' });
  fields(manifest.snapshot, { string: 'id createdAt head', array: 'staged working' });
  assert.equal(manifest.snapshot.id, saved.id);
  for (const layer of ['working', 'staged']) {
    fields(manifest.snapshot[layer][0], { string: 'path blobOid mode', number: 'bytes' });
  }
  const { receipt, receiptSha256 } = read(out + '.handoff.json');
  assert.equal(receiptSha256, copy.receiptSha256);
  assert.equal(receipt.version, 1);
  assert.equal(receipt.id, saved.id);
  fields(receipt, { string: 'id layer kind createdAt exportedAt sourceSha256 sha256', number: 'files bytes' });
}
