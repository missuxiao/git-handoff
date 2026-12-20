import { createHash } from 'node:crypto';

export type Layer = 'working' | 'staged';
export type Entry = { path: string; blobOid: string; bytes: number; mode: '100644' | '100755' };
export type Snapshot = { id: string; createdAt: string; head: string; working: Entry[]; staged: Entry[] };
export type Source = { snapshot: Snapshot; read: (entries: readonly Entry[]) => Iterable<Buffer> };

export const MAX_FILE = 32 * 1024 * 1024;
export const MAX_ENTRIES = 20_000;
export const MAX_METADATA = 16 * 1024 * 1024;
export const INCOMPLETE = '.handoff-incomplete';
export const MARKER = '.handoff-vault';
export const MAX_LAYER = 512 * 1024 * 1024;

// Reject ambiguous names on all platforms, not just on the machine making the backup.
export function portableName(part: string) {
  return !!part && Buffer.byteLength(part) <= 255 &&
    !/[\\/<>:"|?*\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|[. ]$/u.test(part) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(part) &&
    !/^(?:\.git|git~\d+|\.handoff-incomplete|\.handoff-vault)$/i.test(part);
}

export function portablePath(path: unknown): path is string {
  if (typeof path !== 'string' || Buffer.byteLength(path) > 4096) return false;
  const parts = path.split('/');
  return parts.length <= 64 && parts.every(portableName);
}

export function sha256(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function verifyBlob(entry: Entry, data: Buffer) {
  const oid = createHash(entry.blobOid.length === 40 ? 'sha1' : 'sha256')
    .update('blob ' + data.length + '\0').update(data).digest('hex');
  if (data.length !== entry.bytes || oid !== entry.blobOid) {
    throw new Error('Source integrity check failed.');
  }
}

function exact(value: unknown, names: string[]) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

type Directory = Map<string, { name: string; children?: Directory }>;

export function portableNameKey(name: string) {
  return name.normalize('NFC').toUpperCase();
}

function register(root: Directory, path: string) {
  let created = 0;
  const parts = path.split('/');
  let dir = root;
  for (const [i, name] of parts.entries()) {
    const key = portableNameKey(name);
    const last = i === parts.length - 1;
    const old = dir.get(key);
    if (old && (old.name !== name || last || !old.children)) throw new Error('Conflicting paths in snapshot.');
    const children: Directory | undefined = last ? undefined : old?.children ?? new Map();
    if (!old && children) created++;
    if (!old) dir.set(key, { name, children });
    if (children) dir = children;
  }
  return created;
}

// A vault is portable, not trusted input. Do not feed arbitrary keys or paths to the filesystem.
export function validateSnapshot(value: unknown): Snapshot {
  const s = value as Snapshot;
  if (!exact(s, ['id', 'head', 'createdAt', 'working', 'staged']) ||
      typeof s.id !== 'string' || !/^[0-9a-f]{24}$/.test(s.id) ||
      typeof s.head !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s.head) ||
      typeof s.createdAt !== 'string' || !Number.isFinite(Date.parse(s.createdAt)) ||
      new Date(s.createdAt).toISOString() !== s.createdAt) throw new Error('Invalid snapshot metadata.');
  const sizes = new Map<string, number>();
  for (const layer of [s.working, s.staged]) {
    if (!Array.isArray(layer) || layer.length > MAX_ENTRIES) throw new Error('Invalid or oversized snapshot layer.');
    let bytes = 0;
    let directories = 0;
    const names: Directory = new Map();
    for (const entry of layer) {
      if (!exact(entry, ['path', 'blobOid', 'bytes', 'mode']) ||
          typeof entry.blobOid !== 'string' || entry.blobOid.length !== s.head.length ||
          !/^[0-9a-f]+$/.test(entry.blobOid) || (entry.mode !== '100644' && entry.mode !== '100755') ||
          !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > MAX_FILE ||
          (sizes.has(entry.blobOid) && sizes.get(entry.blobOid) !== entry.bytes)) {
        throw new Error('Invalid snapshot file record.');
      }
      if (!portablePath(entry.path)) throw new Error('Unsupported path in snapshot.');
      directories += register(names, entry.path);
      if (directories > MAX_ENTRIES) throw new Error('Too many snapshot directories.');
      sizes.set(entry.blobOid, entry.bytes);
      bytes += entry.bytes;
      if (bytes > MAX_LAYER) throw new Error('Snapshot layer exceeds 512 MiB.');
    }
  }
  if (Buffer.byteLength(JSON.stringify(s)) > MAX_METADATA) throw new Error('Snapshot metadata is too large.');
  return s;
}
