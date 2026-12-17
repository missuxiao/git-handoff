import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderBanner } from '../dist/src/commands/banner.js';

const sgr = /\x1b\[[0-9;]+m/g;

test('wordmark fits the terminal with or without SGR and never emits cursor commands', () => {
  for (const columns of [8, 12, 20, 36, 47, 48, 49, 50, 58, 60, 70, 73, 74, 75, 80, 120, 4096]) {
    const plain = renderBanner(columns, false);
    const colored = renderBanner(columns, true);
    assert.equal(colored.replace(sgr, ''), plain);
    assert.doesNotMatch(plain, /[\x00-\x09\x0b-\x1f\x7f]|\s$/);
    if (columns >= 12) assert.match(plain, /Git Handoff/);
    for (const line of plain.split('\n')) assert.ok(line.length < columns, `${columns} columns: ${line}`);
  }
});

test('wide and medium banners have aligned rounded frames, with a compact narrow fallback', () => {
  const medium = renderBanner(60, false).split('\n');
  const wide = renderBanner(80, false).split('\n');
  for (const rows of [medium, wide]) {
    assert.match(rows[0], /^╭.*Git Handoff.*╮$/);
    assert.match(rows.at(-1), /^╰─+╯$/);
    assert.ok(rows.filter(row => row.includes('█')).length >= 5);
    assert.ok(rows.every(row => row.length === rows[0].length));
  }
  assert.ok(wide[0].length > medium[0].length);
  assert.match(renderBanner(80, true), /\x1b\[38;2;/);
  assert.equal(renderBanner(40, false).split('\n').length, 1);
});
