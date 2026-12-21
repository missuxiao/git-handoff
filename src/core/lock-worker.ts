import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';

// The OS releases the lock if this process is killed. No SQL writes.
const db = new DatabaseSync(workerData);
try {
  db.exec('PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE');
  parentPort!.once('message', () => db.close());
  parentPort!.postMessage(true);
} catch {
  db.close();
  parentPort!.postMessage(false);
}
