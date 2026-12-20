import { isDeepStrictEqual } from 'node:util';
import { checkpointInventory, type Checkpoint } from './checkpoint.js';
import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { repositoryWithIndex, untracked } from './git.js';
import { treeEntries } from './git-source.js';
import { directoryId, fileWatch } from './places.js';
import { sha256, type Entry } from './snapshot.js';
import { blobName, pointName, readBlob, readManifest, vaultPath } from './vault.js';

type Status = 'unchecked' | 'missing' | 'verified' | 'failed';

function layerDigest(entries: Entry[]) {
  return sha256(JSON.stringify(entries.map(e => [e.path, e.mode, e.blobOid, e.bytes])));
}

function inspector(value: string) {
  const place = vaultPath(value);
  const { out, folderId } = place;
  const watched = fileWatch();
  watched.watch(out);
  // Cache digests, not file contents or entire trees. A shared object is
  // reusable only for exactly the same Git ID, byte count and vault hash.
  const trees = new Map<string, string>();
  const objects = new Map<string, boolean>();
  function matches(root: string, oid: string, entries: Entry[]) {
    if (!trees.has(oid)) trees.set(oid, layerDigest(treeEntries(root, oid)));
    return trees.get(oid) === layerDigest(entries);
  }

  function check(point: Pick<Checkpoint, 'id' | 'head' | 'createdAt' | 'worktree' | 'oid' | 'indexOid'>): Status {
    const file = join(out, pointName(point.id));
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    watched.watch(file, stat);
    if (!stat) return 'missing';
    if (directoryId(out) !== folderId) throw new Error();
    try {
      const { snapshot, byOid } = readManifest(out, point.id);
      if (snapshot.head !== point.head || snapshot.createdAt !== point.createdAt ||
          !matches(point.worktree, point.oid, snapshot.working) ||
          !matches(point.worktree, point.indexOid, snapshot.staged)) return 'failed';

      for (const layer of [snapshot.working, snapshot.staged]) {
        for (const entry of layer) {
          const hash = byOid.get(entry.blobOid)!;
          const key = [hash, entry.blobOid, entry.bytes].join(':');
          if (!objects.has(key)) {
            if (directoryId(out) !== folderId) return 'failed';
            watched.watch(join(out, blobName(hash)));
            objects.set(key, false);
            readBlob(out, entry, hash);
            objects.set(key, true);
          }
          if (!objects.get(key)) return 'failed';
        }
      }
      return 'verified';
    } catch {
      return 'failed';
    }
  }

  function finish() {
    if (!isDeepStrictEqual(place, vaultPath(value))) throw new Error();
    watched.check();
  }
  return { check, finish };
}

function inventory(cwd: string) {
  const repo = repositoryWithIndex(cwd);
  const menu = checkpointInventory(repo, 'summary');
  return { repo, menu };
}

export function coverage(cwd: string, vault?: string) {
  try {
    const before = inventory(cwd);
    const scan = vault === undefined ? undefined : inspector(vault);
    const points = before.menu.map(point => ({
      id: point.id, shortId: point.shortId, status: scan?.check(point) ?? 'unchecked' as const,
    }));
    const drafts = untracked(before.repo.root);
    if (!isDeepStrictEqual(before, inventory(cwd)) || !isDeepStrictEqual(drafts, untracked(before.repo.root))) {
      throw new Error();
    }
    scan?.finish();
    return { points, untracked: drafts.length, checked: !!scan };
  } catch {
    // Never forward filesystem errors, which can contain private paths.
    throw new Error('Cannot inspect coverage. Check the repository and vault, pause writes and retry.');
  }
}
