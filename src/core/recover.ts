import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { gitSource } from './git-source.js';
import { changed, confirmation, directoryId, gitContext, location } from './places.js';
import { audit, checkOutput, encodeReceipt, receiptSuffix, treeHash, type Fingerprint, type Receipt } from './receipt.js';
import { INCOMPLETE, portablePath, sha256, type Entry, type Layer, type Source } from './snapshot.js';
import { vaultSource } from './vault.js';
import { publishFile, readBytes, storeBytes } from './vault-io.js';

type Selection = { layer: Layer; file?: string; vault?: string; expect?: string };
const exportError = 'Export failed. Check the destination for incomplete or pending files; retry at a new path.';

function openSource(cwd: string, id: string, options: Selection) {
  const { layer, file, vault, expect } = options;
  if (!id || !['working', 'staged'].includes(layer) || (file !== undefined && !portablePath(file)) ||
      (vault === undefined && expect !== undefined)) throw new Error('Choose a regular file or tree and a layer.');
  let source: Source;
  let binding;
  let roots: string[];
  if (vault !== undefined) {
    const stored = vaultSource(vault, id, expect);
    source = stored;
    binding = [stored.place, stored.sha256];
    roots = [stored.place.out];
  } else {
    const context = gitContext(cwd);
    source = gitSource(cwd, id, { layer, file });
    binding = context;
    roots = context.roots;
  }
  const { snapshot } = source;
  const entries = file === undefined ? snapshot[layer] : snapshot[layer].filter(e => e.path === file);
  if (file !== undefined && entries.length !== 1) throw new Error('No regular file in this checkpoint layer.');
  const sourceSha256 = sha256(JSON.stringify([snapshot.id, snapshot.createdAt, snapshot.head, layer, entries]));
  return { source, entries, binding, roots, sourceSha256 };
}

export function files(cwd: string, id: string, options: Omit<Selection, 'file'>) {
  const { source, entries } = openSource(cwd, id, options);
  return { id: source.snapshot.id, createdAt: source.snapshot.createdAt, layer: options.layer, files: entries };
}

// Create each directory ourselves, never reuse a pre-existing directory or follow a link.
function treeWriter(out: string, stableParent: () => void) {
  stableParent();
  mkdirSync(out, { mode: 0o700 });
  const created = new Map([[out, directoryId(out)]]);
  const marker = randomBytes(16);
  const markPath = join(out, INCOMPLETE);
  const check = (folder: string) => {
    if (directoryId(folder) !== created.get(folder)) throw new Error(changed);
  };
  if (!storeBytes(out, INCOMPLETE, marker, () => check(out))) throw new Error(changed);
  const markStat = lstatSync(markPath, { bigint: true });

  function put(entry: Entry, data: Buffer) {
    let folder = out;
    check(folder);
    for (const part of entry.path.split('/').slice(0, -1)) {
      folder = join(folder, part);
      if (!created.has(folder)) {
        mkdirSync(folder, { mode: 0o700 });
        created.set(folder, directoryId(folder));
      }
      check(folder);
    }
    publishFile(folder, basename(entry.path), data, () => {
      check(out);
      check(folder);
    });
  }

  function finish() {
    check(out);
    const now = lstatSync(markPath, { bigint: true });
    if (now.dev !== markStat.dev || now.ino !== markStat.ino || now.nlink !== 1n ||
        !readBytes(out, INCOMPLETE, marker.length).equals(marker)) throw new Error(changed);
    unlinkSync(markPath);
  }
  return { put, finish, checkRoot: () => check(out) };
}

export function recover(cwd: string, id: string, options: Selection, output: string, confirm?: string) {
  const { layer, file } = options;
  const { source, entries, roots, binding, sourceSha256 } = openSource(cwd, id, options);
  const { snapshot } = source;
  const dest = location(output, 'new', roots);
  const { out } = dest;
  const receiptPath = out + receiptSuffix;
  location(receiptPath, 'new', roots);
  const kind = file === undefined ? 'tree' as const : 'file' as const;
  const plan = {
    id: snapshot.id, createdAt: snapshot.createdAt, layer, kind, file, out, receipt: receiptPath,
    files: entries.length, bytes: entries.reduce((n, e) => n + e.bytes, 0), sourceSha256,
    blobOid: file === undefined ? undefined : entries[0].blobOid,
  };
  const token = confirmation(['export-v1', plan, binding, dest], confirm);
  if (confirm === undefined) return { ...plan, dryRun: true as const, token };

  function stableParent() {
    if (directoryId(dirname(out)) !== dest.parentId ||
        location(receiptPath, 'new', roots).parentId !== dest.parentId) throw new Error(changed);
  }
  function recheck() {
    const now = openSource(cwd, id, options);
    if (now.sourceSha256 !== sourceSha256 || JSON.stringify(now.binding) !== JSON.stringify(binding)) throw new Error(changed);
    stableParent();
  }

  // Verify all selected source objects before exposing even the first file of a tree.
  if (kind === 'tree') {
    for (const _ of source.read(entries)) { /* both sources validate each object */ }
    recheck();
  }
  const rows: Fingerprint[] = [];
  try {
    const tree = kind === 'tree' ? treeWriter(out, stableParent) : undefined;
    for (const data of source.read(entries)) {
      const entry = entries[rows.length];
      if (tree) tree.put(entry, data);
      else {
        recheck();
        publishFile(dirname(out), basename(out), data, stableParent);
      }
      rows.push({ path: entry.path, bytes: entry.bytes, sha256: sha256(data) });
    }
    if (rows.length !== entries.length) throw new Error(changed);
    if (tree) recheck();
    const receipt: Receipt = {
      version: 1, id: snapshot.id, layer, kind, createdAt: snapshot.createdAt, exportedAt: new Date().toISOString(),
      sourceSha256, files: rows.length, bytes: plan.bytes, sha256: tree ? treeHash(rows) : rows[0].sha256,
    };
    tree?.checkRoot();
    checkOutput(out, receipt, !!tree);
    const encoded = encodeReceipt(receipt);
    stableParent();
    publishFile(dirname(out), basename(receiptPath), encoded.data, () => {
      tree?.checkRoot();
      stableParent();
    });
    tree?.finish();
    // Publication can race another writer. Never certify the pre-publication view.
    audit(out, encoded.receiptSha256);
    return { ...plan, dryRun: false as const, verified: true as const,
      sha256: receipt.sha256, receiptSha256: encoded.receiptSha256 };
  } catch (err) {
    if (!rows.length && kind === 'file' && err instanceof Error && err.message === 'Source integrity check failed.') throw err;
    throw new Error(exportError);
  }
}
