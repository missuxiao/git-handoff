import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPreview } from '../dist/src/commands/preview-report.js';

const preview = overrides => formatPreview({
  dryRun: true, id: '0'.repeat(24), shortId: 'abcd', label: '改按钮前',
  staged: [], working: [], addedUntracked: [], removedUntracked: [], actions: [], warnings: [],
  ...overrides,
});

test('preview distinguishes the two layers, manual review and untracked names', () => {
  const report = preview({
    actions: [
      { layer: 'staged', path: 'new file', action: 'remove', reason: 'Index only; keep working file.' },
      { layer: 'working', path: 'new file', action: 'blocked', reason: 'Keep added working file; never delete it.' },
      { layer: 'working', path: 'button.ts', action: 'restore' },
      { layer: 'staged', path: 'deleted', action: 'recreate' },
      { layer: 'staged', path: 'only', action: 'blocked', reason: 'Staged version may be the only copy. Back it up before unstaging.' },
    ],
    addedUntracked: ['notes.txt'], removedUntracked: ['draft.txt'],
    warnings: ['Some paths require manual review.', 'Untracked files are names only; contents cannot be restored.'],
  });
  assert.match(report, /Preview only.*abcd.*改按钮前/);
  assert.match(report, /需复核.*Review.*2/);
  assert.match(report, /仅移出暂存区.*保留工作文件.*"new file"/);
  assert.match(report, /工作区.*blocked.*"new file"/);
  assert.match(report, /唯一副本/);
  assert.match(report, /工作区.*restore.*"button.ts"/);
  assert.match(report, /暂存区.*recreate.*"deleted"/);
  assert.match(report, /只记路径.*不能恢复内容/);
  assert.match(report, /新增.*"notes.txt"/);
  assert.match(report, /不再列为未跟踪.*"draft.txt"/);
});

test('empty preview does not claim recovery and still shows untracked limitations', () => {
  const report = preview({ warnings: ['Untracked files are names only; contents cannot be restored.'] });
  assert.match(report, /未写入/);
  assert.match(report, /没有可见变化/);
  assert.match(report, /不能恢复内容/);
  assert.doesNotMatch(report, /safe|恢复成功|全部可恢复/i);
});

test('paths, labels and unknown messages cannot inject terminal controls or new lines', () => {
  const path = 'a "b"\t\r\n\x1b[31m\u2028\u202e';
  const report = preview({
    label: path, actions: [{ layer: 'working', path, action: 'blocked', reason: 'Other\x1b[0m' }],
    warnings: ['more\u009b\u2029'],
  });
  assert.doesNotMatch(report, /[\r\t\x1b\u009b\u2028\u2029\u202e]/);
  assert.ok(report.includes('a \\"b\\"\\t\\r\\n\\u001b'));
  assert.match(report, /Other/);
  assert.match(report, /more/);
});
