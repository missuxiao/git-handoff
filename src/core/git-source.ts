import { checkpointMenu, historicalCheckpoint } from './checkpoint.js';
import { git, gitBytes } from './git.js';
import {
  MAX_ENTRIES, MAX_FILE, MAX_METADATA, portablePath, validateSnapshot, verifyBlob,
  type Entry, type Layer, type Source,
} from './snapshot.js';

const invalidTree = 'Only regular tracked files with readable sizes can be exported.';
const invalidBatch = 'Source integrity check failed.';

export function treeEntries(root: string, tree: string, file?: string, history = false): Entry[] {
  const args = ['--literal-pathspecs', 'ls-tree', '-z', '-l', '--full-tree'];
  if (file === undefined) args.push('-r');
  args.push(tree, '--');
  if (file !== undefined) args.push(file);
  const output = git(root, args);
  if (Buffer.byteLength(output) > MAX_METADATA) throw new Error('Snapshot metadata is too large.');
  const records = output.split('\0', MAX_ENTRIES + 2);
  if (records.length > MAX_ENTRIES + 1) throw new Error('Invalid or oversized snapshot layer.');
  if (records.pop() !== '') throw new Error(invalidTree);
  // A name may have denoted a directory, symlink or gitlink at a different
  // point. Count that as no regular file only for an exact history lookup.
  if (history && file && records.length === 1) {
    const other = /^(?:040000 tree|160000 commit|120000 blob) (?:[a-f0-9]{40}|[a-f0-9]{64}) +(?:-|[0-9]+)\t/.exec(records[0]);
    if (other && records[0].slice(other[0].length) === file) return [];
  }
  const entries = records.map((record): Entry => {
    const match = /^(100644|100755) blob ([a-f0-9]{40}|[a-f0-9]{64}) +([0-9]+)\t/.exec(record);
    if (!match) throw new Error(invalidTree);
    const bytes = Number(match[3]);
    if (!Number.isSafeInteger(bytes) || bytes > MAX_FILE) throw new Error('Copy limit: 32 MiB.');
    const mode = match[1] as Entry['mode'];
    return { path: record.slice(match[0].length), mode, blobOid: match[2], bytes };
  });
  if (file !== undefined && (entries.length > 1 || (entries.length && entries[0].path !== file))) {
    throw new Error('No regular file in this checkpoint layer.');
  }
  return entries;
}

// Binary data may contain any delimiter. Compare the complete expected header
// then consume the exact declared byte count and the trailing newline.
function readBatch(root: string, entries: Entry[]): Buffer[] {
  if (entries.length === 1) {
    const data = gitBytes(root, ['cat-file', 'blob', entries[0].blobOid]);
    verifyBlob(entries[0], data);
    return [data];
  }
  const input = Buffer.from(entries.map(e => e.blobOid + '\n').join(''));
  const output = gitBytes(root, ['cat-file', '--batch'], input);
  let offset = 0;
  const result = entries.map(entry => {
    const header = Buffer.from(entry.blobOid + ' blob ' + entry.bytes + '\n');
    if (!output.subarray(offset, offset + header.length).equals(header)) throw new Error(invalidBatch);
    offset += header.length;
    const data = output.subarray(offset, offset + entry.bytes);
    offset += entry.bytes;
    if (output[offset++] !== 10) throw new Error(invalidBatch);
    verifyBlob(entry, data);
    return data;
  });
  if (offset !== output.length) throw new Error(invalidBatch);
  return result;
}

export function gitSource(cwd: string, id: string, selection?: { layer: Layer; file?: string }): Source {
  if (selection && (!['staged', 'working'].includes(selection.layer) ||
      (selection.file !== undefined && !portablePath(selection.file)))) {
    throw new Error('Choose one regular tracked file and a layer.');
  }
  const point = historicalCheckpoint(cwd, id);
  const root = point.worktree;
  const working = selection?.layer === 'staged' ? [] : treeEntries(root, point.oid, selection?.file);
  const staged = !selection && point.indexOid === point.oid ? working.slice() :
    selection?.layer === 'working' ? [] : treeEntries(root, point.indexOid, selection?.file);
  if (selection?.file !== undefined && !working.length && !staged.length) {
    throw new Error('No regular file in this checkpoint layer.');
  }
  const snapshot = validateSnapshot({ id: point.id, createdAt: point.createdAt, head: point.head, working, staged });

  // Bound both the binary payload and protocol overhead. Large files travel
  // alone. Only object IDs and sizes from the validated selection are allowed.
  const sizes = new Map<string, number>();
  for (const layer of [snapshot.working, snapshot.staged]) {
    for (const entry of layer) sizes.set(entry.blobOid, entry.bytes);
  }
  function* read(entries: readonly Entry[]) {
    let start = 0;
    while (start < entries.length) {
      const batch: Entry[] = [];
      let bytes = 0;
      while (start < entries.length && batch.length < 256) {
        const entry = entries[start];
        if (!sizes.has(entry.blobOid) || sizes.get(entry.blobOid) !== entry.bytes) throw new Error(invalidBatch);
        if (batch.length && bytes + entry.bytes > 8 * 1024 * 1024) break;
        bytes += entry.bytes;
        batch.push(entry);
        start++;
      }
      yield* readBatch(root, batch);
    }
  }
  return { snapshot, read };
}

// Resolve the index once for the entire timeline. A missing literal path is not
// the same as an unreadable object or an invalid checkpoint.
export function gitHistory(cwd: string, file: string) {
  if (!portablePath(file)) throw new Error('Unsupported path in snapshot.');
  const cache = new Map<string, Entry | null>();
  return checkpointMenu(cwd, 'summary').map(({ id, shortId, createdAt, worktree, oid, indexOid }) => {
    function lookup(tree: string) {
      if (!cache.has(tree)) cache.set(tree, treeEntries(worktree, tree, file, true)[0] ?? null);
      return cache.get(tree)!;
    }
    return { id, shortId, createdAt, readable: true as const, working: lookup(oid), staged: lookup(indexOid) };
  }).filter(point => point.working || point.staged);
}
