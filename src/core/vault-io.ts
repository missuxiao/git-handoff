import { randomBytes } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readdirSync, readSync,
  unlinkSync, writeFileSync, type BigIntStats,
} from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { directoryId } from './places.js';
import { MAX_FILE, portableName } from './snapshot.js';

const MiB = 1024 * 1024;
const pending = /^\.pending-[a-f0-9]{32}$/;

// The caller selects a trusted, stable directory. Object names are never paths.
function target(folder: string, name: string) {
  if (!name || name.length > 200 || /[^a-z0-9._-]/i.test(name) || name.endsWith('.') ||
      /^(?:\.pending-|\.git$|(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))/i.test(name) ||
      !lstatSync(folder).isDirectory()) throw new Error();
  return join(folder, name);
}

function sameFile(a: BigIntStats, b?: BigIntStats) {
  return a.isFile() && a.ino !== 0n && b?.isFile() && a.dev === b.dev && a.ino === b.ino;
}

const readOnly = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

// Some Windows runtimes return dev=0 for a path but a real volume ID for an
// open handle. Resolve it from another handle instead of ignoring the volume.
function fileStat(path: string): BigIntStats;
function fileStat(path: string, optional: true): BigIntStats | undefined;
function fileStat(path: string, optional = false) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: !optional });
  if (process.platform !== 'win32' || !stat?.isFile() || stat.dev !== 0n) return stat;
  const fd = openSync(path, readOnly);
  try {
    const resolved = fstatSync(fd, { bigint: true });
    if (!resolved.isFile() || stat.ino !== resolved.ino || stat.birthtimeNs !== resolved.birthtimeNs) throw new Error();
    return resolved;
  } finally {
    closeSync(fd);
  }
}

// Death between link and unlink can leave a completely written object with its
// staging name. Never read a staging name or accept arbitrary aliases.
function privateFile(folder: string, path: string, stat: BigIntStats, internal: boolean) {
  if (stat.nlink === 1n) return true;
  if (!internal || stat.nlink !== 2n) return false;
  if (readdirSync(folder).some(name =>
    pending.test(name) && sameFile(stat, fileStat(join(folder, name), true)))) return true;
  // The writer may just have unlinked its staging name.
  const current = fileStat(path);
  return current.nlink === 1n && sameFile(stat, current);
}

function readHandle(fd: number, path: string, initial: BigIntStats, limit: number, expected?: Buffer) {
  const stat = fstatSync(fd, { bigint: true });
  if (!sameFile(initial, stat) || stat.size > limit) throw new Error();
  const size = Number(stat.size);
  if (expected && size !== expected.length) throw new Error();
  // Compare staged bytes in small chunks instead of allocating a second full blob.
  const result = Buffer.alloc(expected ? Math.min(65536, size) : size);
  for (let pos = 0; pos < size;) {
    const n = readSync(fd, result, expected ? 0 : pos, Math.min(result.length, size - pos), pos);
    if (!n || (expected && !result.subarray(0, n).equals(expected.subarray(pos, pos + n)))) throw new Error();
    pos += n;
  }
  const after = fstatSync(fd, { bigint: true });
  if (!sameFile(stat, fileStat(path)) || stat.size !== after.size ||
      stat.mtimeNs !== after.mtimeNs) throw new Error();
  return result;
}

// Receipts cover user-named files too, not just internal ASCII object names.
export function readCopy(folder: string, name: string, limit: number): Buffer {
  try {
    if (!portableName(name) || !lstatSync(folder).isDirectory()) throw new Error();
    return readRegular(folder, join(folder, name), limit, false);
  } catch {
    throw new Error('Cannot safely read exported file.');
  }
}

export function readBytes(folder: string, name: string, limit: number): Buffer {
  try {
    return readRegular(folder, target(folder, name), limit, true);
  } catch {
    throw new Error('Cannot safely read backup file.');
  }
}

function readRegular(folder: string, path: string, limit: number, internal: boolean) {
  const initial = fileStat(path);
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 64 * MiB ||
      !initial.isFile() || initial.size > limit || !privateFile(folder, path, initial, internal)) throw new Error();
  const fd = openSync(path, readOnly);
  try {
    const data = readHandle(fd, path, initial, limit);
    if (!privateFile(folder, path, fstatSync(fd, { bigint: true }), internal)) throw new Error();
    return data;
  } finally {
    closeSync(fd);
  }
}

function syncDirectory(folder: string) {
  if (process.platform === 'win32') return;
  const fd = openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } catch (error) {
    // Some filesystems support syncing files but not directories.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EINVAL' && code !== 'ENOTSUP') throw error;
  } finally {
    closeSync(fd);
  }
}

function publish(folder: string, path: string, data: Buffer, recheck: () => void, reuse?: () => boolean) {
  if (lstatSync(path, { throwIfNoEntry: false })) {
    if (!reuse?.()) throw new Error();
    return false;
  }
  const identity = directoryId(folder);
  recheck();
  const temp = join(folder, '.pending-' + randomBytes(16).toString('hex'));
  if (temp.toLowerCase() === path.toLowerCase()) throw new Error();
  const fd = openSync(temp, 'wx+', 0o600);
  try {
    const created = fstatSync(fd, { bigint: true });
    recheck();
    if (directoryId(folder) !== identity || !sameFile(created, fileStat(temp)) ||
        fstatSync(fd, { bigint: true }).nlink !== 1n) throw new Error();
    writeFileSync(fd, data);
    fsyncSync(fd);
    // A potentially slow source/directory recheck must not follow the last byte comparison.
    recheck();
    readHandle(fd, temp, created, data.length, data);
    if (directoryId(folder) !== identity || !sameFile(created, fileStat(temp)) ||
        fstatSync(fd, { bigint: true }).nlink !== 1n) throw new Error();
    let published = true;
    try {
      // Unlike rename, link cannot replace another publisher's final name.
      linkSync(temp, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !reuse?.()) throw error;
      published = false;
    }
    if (published && !sameFile(created, fileStat(path))) throw new Error();
    if (!sameFile(created, fileStat(temp))) throw new Error();
    unlinkSync(temp);
    syncDirectory(folder);
    return published;
  } finally {
    closeSync(fd);
  }
}

export function storeBytes(folder: string, name: string, data: Buffer, recheck: () => void = () => {}): boolean {
  try {
    if (data.length > 64 * MiB) throw new Error();
    recheck();
    return publish(folder, target(folder, name), data, recheck, () => readBytes(folder, name, data.length).equals(data));
  } catch {
    throw new Error('Cannot safely publish backup file.');
  }
}

// Unlike a content-addressed object, an export cannot reuse even an identical file.
export function publishFile(folder: string, name: string, data: Buffer, recheck: () => void): void {
  try {
    if (!portableName(name) || data.length > MAX_FILE || !lstatSync(folder).isDirectory()) throw new Error();
    publish(folder, join(folder, name), data, recheck);
  } catch {
    throw new Error('Cannot safely publish file.');
  }
}

export function packBlob(data: Buffer): Buffer {
  try {
    if (data.length > MAX_FILE) throw new Error();
    return deflateSync(data, { maxOutputLength: 33 * MiB });
  } catch {
    throw new Error('Cannot compress backup data.');
  }
}

export function unpackBlob(packed: Buffer, bytes: number): Buffer {
  try {
    if (packed.length > 33 * MiB || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_FILE) throw new Error();
    // info:true also reports consumed input, so a valid stream plus junk is not accepted.
    const { buffer, engine } = inflateSync(packed, { info: true, maxOutputLength: Math.max(1, bytes) }) as
      unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    if (engine.bytesWritten !== packed.length || buffer.length !== bytes) throw new Error();
    return buffer;
  } catch {
    throw new Error('Invalid compressed backup data.');
  }
}
