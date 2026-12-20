import { lstatSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { directoryId, fileWatch, location } from './places.js';
import { INCOMPLETE, MAX_ENTRIES, MAX_FILE, MAX_LAYER, portableNameKey, portablePath, sha256, type Layer } from './snapshot.js';
import { readCopy } from './vault-io.js';

export const receiptSuffix = '.handoff.json';
export type Fingerprint = { path: string; bytes: number; sha256: string };
export type Receipt = {
  version: 1;
  id: string;
  layer: Layer;
  kind: 'tree' | 'file';
  createdAt: string;
  exportedAt: string;
  sourceSha256: string;
  files: number;
  bytes: number;
  sha256: string;
};

const invalid = 'Missing or invalid recovery receipt.';
const mismatch = 'Export does not match its receipt.';
const incomplete = 'Incomplete export. Use a new destination to retry.';
const hash = /^[0-9a-f]{64}$/;

export function treeHash(rows: Fingerprint[]) {
  const records = rows.map(row => JSON.stringify([row.path.normalize('NFC'), row.bytes, row.sha256]));
  return sha256(JSON.stringify(records.sort()));
}

export function encodeReceipt(receipt: Receipt) {
  const receiptSha256 = sha256(JSON.stringify(receipt));
  return { receiptSha256, data: Buffer.from(JSON.stringify({ receipt, receiptSha256 })) };
}

function getReceipt(out: string, expect?: string) {
  try {
    const data = readCopy(dirname(out), basename(out) + receiptSuffix, 4096);
    const receipt: Receipt = JSON.parse(data.toString('utf8')).receipt;
    const encoded = encodeReceipt(receipt);
    if (!encoded.data.equals(data) || Object.keys(receipt).length !== 10 || receipt.version !== 1 ||
        typeof receipt.id !== 'string' || !/^[0-9a-f]{24}$/.test(receipt.id) ||
        !['working', 'staged'].includes(receipt.layer) || !['file', 'tree'].includes(receipt.kind) ||
        !Number.isSafeInteger(receipt.files) || receipt.files < 0 || receipt.files > MAX_ENTRIES ||
        !Number.isSafeInteger(receipt.bytes) || receipt.bytes < 0 || receipt.bytes > MAX_LAYER ||
        [receipt.sha256, receipt.sourceSha256].some(s => typeof s !== 'string' || !hash.test(s)) ||
        [receipt.createdAt, receipt.exportedAt].some(s => typeof s !== 'string' || new Date(s).toISOString() !== s) ||
        (expect !== undefined && expect !== encoded.receiptSha256)) throw new Error();
    return { ...receipt, receiptSha256: encoded.receiptSha256 };
  } catch {
    throw new Error(invalid);
  }
}

// Do not accept paths from a receipt. Walk only the selected destination, never following links.
export function checkOutput(out: string, receipt: Receipt, allowMarker = false, recheck?: () => void) {
  const { watch, check } = fileWatch();
  watch(out);
  if (receipt.kind === 'file') {
    const bytes = readCopy(dirname(out), basename(out), MAX_FILE);
    if (receipt.files !== 1 || bytes.length !== receipt.bytes || sha256(bytes) !== receipt.sha256) throw new Error(mismatch);
  } else {
    checkTree(out, receipt, allowMarker, watch);
  }
  if (recheck) {
    watch(out + receiptSuffix);
    recheck();
  }
  // Recheck parent paths before children, including earlier subtrees.
  check(mismatch);
}

function checkTree(out: string, receipt: Receipt, allowMarker: boolean,
    watch: ReturnType<typeof fileWatch>['watch']) {
  const rows: Fingerprint[] = [];
  let bytes = 0;
  let directories = 0;
  const decode = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
  function visit(folder: string, prefix: string) {
    const identity = directoryId(folder);
    const names = readdirSync(folder, { encoding: 'buffer' }).sort(Buffer.compare);
    if (prefix && !names.length) throw new Error(mismatch);
    const siblings = new Set<string>();
    for (const nameBytes of names) {
      const name = decode.decode(nameBytes);
      if (!prefix && name === INCOMPLETE && allowMarker) continue;
      // Match snapshot registration before treeHash normalizes full paths.
      const key = portableNameKey(name);
      if (siblings.has(key)) throw new Error(mismatch);
      siblings.add(key);
      const relative = prefix + name;
      if (!portablePath(relative)) throw new Error(mismatch);
      const path = join(folder, name);
      const stat = lstatSync(path, { bigint: true });
      watch(path, stat);
      if (stat.isDirectory()) {
        if (++directories > MAX_ENTRIES) throw new Error(mismatch);
        visit(path, relative + '/');
      } else {
        if (!stat.isFile() || rows.length >= receipt.files || stat.size > receipt.bytes - bytes) throw new Error(mismatch);
        const data = readCopy(folder, name, Math.min(MAX_FILE, receipt.bytes - bytes));
        bytes += data.length;
        rows.push({ path: relative, bytes: data.length, sha256: sha256(data) });
      }
    }
    const after = readdirSync(folder, { encoding: 'buffer' }).sort(Buffer.compare);
    if (identity !== directoryId(folder) || after.length !== names.length ||
        names.some((name, i) => !name.equals(after[i]))) throw new Error(mismatch);
  }
  visit(out, '');
  if (rows.length !== receipt.files || bytes !== receipt.bytes || treeHash(rows) !== receipt.sha256) throw new Error(mismatch);
}

export function audit(output: string, expect?: string) {
  const place = location(output, 'read');
  if (place.folderId && lstatSync(join(place.out, INCOMPLETE), { throwIfNoEntry: false })) throw new Error(incomplete);
  const receipt = getReceipt(place.out, expect);
  checkOutput(place.out, receipt, false, () => {
    getReceipt(place.out, receipt.receiptSha256);
    if (JSON.stringify(location(output, 'read')) !== JSON.stringify(place)) throw new Error(mismatch);
  });
  return { ...receipt, verified: true as const };
}
