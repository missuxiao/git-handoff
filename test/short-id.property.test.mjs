import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { withShortIds } from '../dist/src/core/checkpoint.js';

// Vary common prefixes deterministically so every failing case is reproducible.
const digits = i => createHash('sha256').update(String(i)).digest('hex').slice(0, 16);

test('short IDs preserve order and use the shortest unique prefix of at least four digits', () => {
  for (let seed = 0; seed < 256; seed++) {
    const length = seed % 16;
    const prefix = digits(seed).slice(0, length);
    const suffixes = new Set();
    for (let i = 0; i < 128; i++) {
      const tail = digits(256 + seed * 128 + i);
      suffixes.add(i % 3 ? prefix + tail.slice(length) : tail);
    }
    const keys = [...suffixes];
    const points = keys.map(key => ({ id: '12345678' + key }));
    const before = structuredClone(points);
    const result = withShortIds(points);
    assert.deepEqual(points, before);
    assert.deepEqual(result.map(p => p.id), before.map(p => p.id));
    for (const { id, shortId } of result) {
      const key = id.slice(8);
      assert.ok(shortId.length >= 4 && key.startsWith(shortId));
      const other = keys.filter(k => k !== key);
      assert.ok(!other.some(k => k.startsWith(shortId)), 'ambiguous ID at seed ' + seed);
      if (shortId.length > 4) {
        assert.ok(other.some(k => k.startsWith(shortId.slice(0, -1))), 'nonminimal ID at seed ' + seed);
      }
    }
  }
});
