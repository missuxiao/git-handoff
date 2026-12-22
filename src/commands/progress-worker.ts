import { writeSync } from 'node:fs';
import { workerData } from 'node:worker_threads';

const { stage, labels, start } = workerData as {
  stage: Int32Array; labels: string[]; start: number;
};
const clear = '\r' + ' '.repeat(38) + '\r';
let shown = false;
for (;;) {
  const index = Atomics.load(stage, 0);
  if (index < 0) break;
  const elapsed = performance.now() - start;
  if (elapsed >= 1000) {
    const bar = '#'.repeat(index) + '-'.repeat(labels.length - index);
    const line = `[${bar}] ${index + 1}/${labels.length} ${labels[index]} ${Math.floor(elapsed / 1000)}s`;
    writeSync(2, (shown ? clear : '\r') + line);
    shown = true;
  }
  Atomics.wait(stage, 0, index, Math.max(1, 1000 - elapsed % 1000));
}
if (shown) writeSync(2, clear);
