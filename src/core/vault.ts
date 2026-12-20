import { lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitSource } from './git-source.js';
import { changed, confirmation, directoryId, fileStamp, fileWatch, gitContext, location } from './places.js';
import {
  MARKER, MAX_METADATA, portablePath, sha256, validateSnapshot, verifyBlob,
  type Entry, type Snapshot, type Source,
} from './snapshot.js';
import { packBlob, readBytes, storeBytes, unpackBlob } from './vault-io.js';

const magic = Buffer.from('Git Handoff offline vault v1\n');
const invalid = 'Invalid or damaged backup manifest.';
const badFolder = 'Use a new backup directory or an existing Git Handoff vault.';
const maxManifest = MAX_METADATA + 4 * 1024 * 1024;
const digest = /^[a-f0-9]{64}$/;
export const pointName = (id: string) => 'point-' + id + '.json';
export const blobName = (hash: string) => 'blob-' + hash + '.z';

function checkMarker(folder: string) {
  if (!readBytes(folder, MARKER, magic.length).equals(magic)) throw new Error(badFolder);
}

export function vaultPath(value: string, allowNew = false, roots: string[] = []) {
  const place = location(value, 'vault', roots);
  const marked = !!place.folderId && !!lstatSync(join(place.out, MARKER), { throwIfNoEntry: false });
  if (marked) checkMarker(place.out);
  else if (!allowNew || (place.folderId && readdirSync(place.out).length)) throw new Error(badFolder);
  return { ...place, marked };
}

function identities(folder: string, names: Iterable<string> = readdirSync(folder)) {
  const ids: string[] = [];
  for (const name of names) {
    const match = /^point-([0-9a-f]{24})\.json$/.exec(name);
    if (match) ids.push(match[1]);
  }
  return ids;
}

function select(folder: string, input: string) {
  const key = input.toLowerCase();
  if (/^[0-9a-f]{24}$/.test(key)) return key;
  if (!/^[0-9a-f]{4,16}$/.test(key)) throw new Error('Invalid backup ID. List the vault for available IDs.');
  const ids = identities(folder).filter(id => id.slice(8).startsWith(key));
  if (ids.length !== 1) throw new Error('Missing or ambiguous backup ID. List the vault for available IDs.');
  return ids[0];
}

function unique(snapshot: Snapshot) {
  const objects = new Map<string, Entry>();
  for (const layer of [snapshot.working, snapshot.staged]) {
    for (const entry of layer) objects.set(entry.blobOid, entry);
  }
  return [...objects.values()];
}

function summary(snapshot: Snapshot) {
  const { id, createdAt, head, staged, working } = snapshot;
  const objects = unique(snapshot);
  return { id, createdAt, head, stagedFiles: staged.length, workingFiles: working.length,
    uniqueObjects: objects.length, uniqueBytes: objects.reduce((total, entry) => total + entry.bytes, 0) };
}

// The manifest is the commit point. It contains neither the repository location
// nor the user's label, branch, untracked paths or Git history.
function manifest(snapshot: Snapshot, hashes: string[]) {
  const body = { version: 1, snapshot, hashes };
  return { ...body, sha256: sha256(JSON.stringify(body)) };
}

// Keep each point self-contained: no delta chain to lose when another point
// is damaged. The digest always covers the same logical manifest, not zlib bytes.
function envelope(packed: Buffer, bytes: number) {
  return Buffer.from(JSON.stringify({ encoding: 'deflate-base64', bytes, data: packed.toString('base64') }));
}

function encodeManifest(record: ReturnType<typeof manifest>) {
  const raw = Buffer.from(JSON.stringify(record));
  if (raw.length > maxManifest) throw new Error(invalid);
  if (raw.length < 4096) return raw;
  const compact = envelope(packBlob(raw), raw.length);
  return compact.length < raw.length ? compact : raw;
}

export function readManifest(folder: string, id: string, expect?: string) {
  let raw = readBytes(folder, pointName(id), maxManifest);
  let record;
  const decode = new TextDecoder('utf-8', { fatal: true });
  try {
    record = JSON.parse(decode.decode(raw));
    if (record?.encoding === 'deflate-base64') {
      const { bytes, data } = record;
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > maxManifest || typeof data !== 'string') throw new Error();
      const compressed = Buffer.from(data, 'base64');
      if (!envelope(compressed, bytes).equals(raw)) throw new Error();
      raw = unpackBlob(compressed, bytes);
      record = JSON.parse(decode.decode(raw));
    }
  } catch {
    throw new Error(invalid);
  }
  const snapshot = validateSnapshot(record?.snapshot);
  const objects = unique(snapshot);
  const hashes: unknown = record.hashes;
  if (snapshot.id !== id || !Array.isArray(hashes) || hashes.length !== objects.length ||
      !hashes.every(hash => typeof hash === 'string' && digest.test(hash))) throw new Error(invalid);
  const checked = manifest(snapshot, hashes);
  if (!raw.equals(Buffer.from(JSON.stringify(checked)))) throw new Error(invalid);
  if (expect !== undefined && expect !== checked.sha256) throw new Error('Backup does not match the expected SHA-256.');
  return { snapshot, sha256: checked.sha256, byOid: new Map(objects.map((e, i) => [e.blobOid, hashes[i] as string])) };
}

export function readBlob(folder: string, entry: Entry, hash: string) {
  const packed = readBytes(folder, blobName(hash), 33 * 1024 * 1024);
  const data = unpackBlob(packed, entry.bytes);
  if (sha256(data) !== hash) throw new Error('Backup content integrity check failed.');
  verifyBlob(entry, data);
  return data;
}

function catalogue(value: string) {
  const { out } = vaultPath(value);
  return menu(out, identities(out));
}

function menu(out: string, ids: string[]) {
  // ID suffixes may collide across repositories. Fall back to the full ID.
  ids.sort((a, b) => a.slice(8).localeCompare(b.slice(8)));
  return ids.map((id, i) => {
    const suffix = id.slice(8);
    let length = 4;
    for (const other of [ids[i - 1], ids[i + 1]]) {
      while (other && length <= 16 && other.slice(8).startsWith(suffix.slice(0, length))) length++;
    }
    const shortId = length > 16 ? id : suffix.slice(0, length);
    return { id, shortId, out };
  });
}

export function vaultHistory(value: string, file: string) {
  if (!portablePath(file)) throw new Error('Unsupported path in snapshot.');
  return catalogue(value).map(({ id, shortId, out }) => {
    try {
      const { snapshot } = readManifest(out, id);
      const match = (entry: Entry) => entry.path === file;
      return { id, shortId, createdAt: snapshot.createdAt, readable: true as const,
        working: snapshot.working.find(match) ?? null, staged: snapshot.staged.find(match) ?? null };
    } catch {
      // Preserve usable results, but never present a partial search as complete.
      return { id, shortId, readable: false as const, createdAt: '' };
    }
  }).filter(p => !p.readable || p.working || p.staged).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function vaultList(value: string) {
  const points = catalogue(value).map(({ id, shortId, out }) => {
    try {
      const item = readManifest(out, id);
      return { ...summary(item.snapshot), shortId, sha256: item.sha256, readable: true as const };
    } catch {
      // A damaged manifest must not hide unrelated rescue points.
      return { id, shortId, readable: false as const, createdAt: '' };
    }
  });
  return points.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function vaultSource(value: string, id: string, expect?: string, watch?: ReturnType<typeof fileWatch>['watch']) {
  const place = vaultPath(value);
  const selected = select(place.out, id);
  watch?.(join(place.out, MARKER));
  watch?.(join(place.out, pointName(selected)));
  const { snapshot, byOid, sha256 } = readManifest(place.out, selected, expect);
  function* read(entries: readonly Entry[]) {
    for (const entry of entries) {
      const hash = byOid.get(entry.blobOid);
      if (!hash || directoryId(place.out) !== place.folderId) throw new Error(changed);
      watch?.(join(place.out, blobName(hash)));
      yield readBlob(place.out, entry, hash);
    }
  }
  return { snapshot, read, place, sha256 } satisfies Source & { place: typeof place; sha256: string };
}

export function verifyVault(value: string, id: string, expect?: string) {
  const { watch, check } = fileWatch();
  const source = vaultSource(value, id, expect, watch);
  for (const _ of source.read(unique(source.snapshot))) { /* readBlob checks both digests */ }
  const after = vaultSource(value, source.snapshot.id, source.sha256);
  if (after.place.folderId !== source.place.folderId) throw new Error(changed);
  check();
  return { ...summary(source.snapshot), sha256: source.sha256, verified: true as const };
}

export function backup(cwd: string, id: string, vault: string, confirm?: string) {
  const context = gitContext(cwd);
  const source = gitSource(cwd, id);
  const snapshot = source.snapshot;
  const target = vaultPath(vault, true, context.roots);
  const folder = target.out;
  const alreadySaved = target.marked && !!lstatSync(join(folder, pointName(snapshot.id)), { throwIfNoEntry: false });
  const plan = { ...summary(snapshot), vault: folder, alreadySaved };
  const token = confirmation(['backup-v1', context, snapshot, target, alreadySaved], confirm);
  if (confirm === undefined) return { ...plan, dryRun: true as const, token };

  if (alreadySaved) {
    const previous = readManifest(folder, snapshot.id);
    if (JSON.stringify(previous.snapshot) !== JSON.stringify(snapshot)) throw new Error(invalid);
    const checked = verifyVault(folder, snapshot.id, previous.sha256);
    if (directoryId(folder) !== target.folderId) throw new Error(changed);
    return { ...plan, ...checked, dryRun: false as const, storedObjects: 0, reusedObjects: plan.uniqueObjects, addedBytes: 0 };
  }

  if (directoryId(dirname(folder)) !== target.parentId) throw new Error(changed);
  if (!target.folderId) mkdirSync(folder, { mode: 0o700 });
  const identity = target.folderId ?? directoryId(folder);
  function stable() {
    if (directoryId(folder) !== identity || directoryId(dirname(folder)) !== target.parentId) throw new Error(changed);
  }
  stable();
  let addedBytes = 0;
  if (!target.marked && storeBytes(folder, MARKER, magic, stable)) addedBytes += magic.length;
  checkMarker(folder);
  const hashes: string[] = [];
  let storedObjects = 0;
  const objects = unique(snapshot);
  for (const data of source.read(objects)) {
    const entry = objects[hashes.length];
    const hash = sha256(data);
    const name = blobName(hash);
    stable();
    if (!lstatSync(join(folder, name), { throwIfNoEntry: false })) {
      const packed = packBlob(data);
      if (storeBytes(folder, name, packed, stable)) {
        storedObjects++;
        addedBytes += packed.length;
      }
    }
    // Reuse the original bytes even if a different zlib version would encode them differently.
    readBlob(folder, entry, hash);
    hashes.push(hash);
  }
  if (hashes.length !== objects.length || JSON.stringify(context) !== JSON.stringify(gitContext(cwd)) ||
      JSON.stringify(snapshot) !== JSON.stringify(gitSource(cwd, id).snapshot)) throw new Error(changed);
  stable();
  checkMarker(folder);
  const record = manifest(snapshot, hashes);
  const bytes = encodeManifest(record);
  if (storeBytes(folder, pointName(snapshot.id), bytes, stable)) addedBytes += bytes.length;
  const checked = verifyVault(folder, snapshot.id, record.sha256);
  stable();
  return { ...plan, ...checked, dryRun: false as const, storedObjects,
    reusedObjects: plan.uniqueObjects - storedObjects, addedBytes };
}

// Capture names and metadata, not file contents. Never follow links or open
// unrecognized files. Recheck after the scan before returning a verdict.
function inventory(folder: string) {
  const items = new Map<string, { stamp: string; bytes: number }>();
  for (const name of readdirSync(folder)) {
    const stat = lstatSync(join(folder, name), { bigint: true });
    const stamp = fileStamp(stat);
    items.set(name, { stamp, bytes: Number(stat.size) });
  }
  return items;
}

export function vaultDoctor(value: string, file?: string) {
  if (file !== undefined && !portablePath(file)) throw new Error('Unsupported path in snapshot.');
  const { out, folderId } = vaultPath(value);
  const directory = fileWatch();
  directory.watch(out);
  const start = inventory(out);
  const referenced = new Set<string>();
  const failures = new Set<string>();
  // A hash alone does not prove the length and Git OID claimed by another manifest.
  const checked = new Map<string, boolean>();
  let logicalBytes = 0;
  const points = menu(out, identities(out, start.keys())).map(({ id, shortId }) => {
    if (directoryId(out) !== folderId) throw new Error(changed);
    let record;
    try {
      record = readManifest(out, id);
    } catch {
      return { id, shortId, readable: false as const, ok: false };
    }
    const { snapshot, byOid } = record;
    function scan(entries: Entry[]) {
      let verified = 0;
      let status = 'absent';
      for (const entry of entries) {
        const hash = byOid.get(entry.blobOid)!;
        const name = blobName(hash);
        referenced.add(name);
        logicalBytes += entry.bytes;
        const key = [hash, entry.blobOid, entry.bytes].join(':');
        let valid = checked.get(key);
        if (valid === undefined) {
          if (directoryId(out) !== folderId) throw new Error(changed);
          try {
            readBlob(out, entry, hash);
            valid = start.has(name);
          } catch {
            valid = false;
          }
          checked.set(key, valid);
          if (!valid) failures.add(name);
        }
        if (valid) verified++;
        if (entry.path === file) status = valid ? 'verified' : 'failed';
      }
      return { total: entries.length, verified, ...(file === undefined ? {} : { file: status }) };
    }
    const working = scan(snapshot.working);
    const staged = scan(snapshot.staged);
    return { id, shortId, readable: true as const, createdAt: snapshot.createdAt, working, staged,
      ok: working.verified === working.total && staged.verified === staged.total };
  });
  if (directoryId(out) !== folderId) throw new Error(changed);
  checkMarker(out);
  let unreferenced = 0, unknown = 0, stored = 0;
  for (const [name, entry] of start) {
    if (fileStamp(lstatSync(join(out, name), { bigint: true })) !== entry.stamp) throw new Error(changed);
    if (/^blob-[a-f0-9]{64}\.z$/.test(name)) {
      if (!referenced.has(name)) unreferenced++;
    } else if (name !== MARKER && !/^point-[a-f0-9]{24}\.json$/.test(name)) unknown++;
    stored += entry.bytes;
  }
  const names = readdirSync(out);
  if (names.length !== start.size || names.some(name => !start.has(name))) throw new Error(changed);
  directory.check();
  const ok = points.length > 0 && !unknown && !unreferenced && points.every(p => p.ok);
  return { ok, points, objects: referenced.size, failedObjects: failures.size, unreferenced, unknown,
    logicalBytes: ok ? logicalBytes : null, storedBytes: ok ? stored : null };
}

// Verify only the selected path, never treating an absent file as damage or
// an unreadable manifest as evidence of deletion. No Git or persistent index.
export function verifiedHistory(value: string, file: string) {
  if (!portablePath(file)) throw new Error('Unsupported path in snapshot.');
  const { out, folderId } = vaultPath(value);
  const ids = identities(out).sort();
  const watched = fileWatch();
  watched.watch(out);
  const checked = new Map<string, boolean>();
  const points = menu(out, [...ids]).map(({id, shortId}) => {
    if (directoryId(out) !== folderId) throw new Error(changed);
    let record;
    try {
      watched.watch(join(out, pointName(id)));
      record = readManifest(out, id);
    } catch {
      return { id, shortId, readable: false as const, createdAt: '' };
    }
    const { snapshot, byOid } = record;
    function inspect(entries: Entry[]) {
      const entry = entries.find(e => e.path === file);
      if (!entry) return 'absent';
      const hash = byOid.get(entry.blobOid)!;
      const key = [hash, entry.blobOid, entry.bytes].join(':');
      if (!checked.has(key)) {
        const name = blobName(hash);
        try {
          watched.watch(join(out, name));
          readBlob(out, entry, hash);
          checked.set(key, true);
        } catch {
          checked.set(key, false);
        }
      }
      return checked.get(key) ? 'verified' : 'failed';
    }
    return { id, shortId, readable: true as const, createdAt: snapshot.createdAt,
      working: inspect(snapshot.working), staged: inspect(snapshot.staged) };
  });
  if (directoryId(out) !== folderId || ids.join() !== identities(out).sort().join()) throw new Error(changed);
  checkMarker(out);
  watched.check();
  return points.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
