import { Worker } from 'node:worker_threads';

export type ReportStage = (stage: number) => void;

// Synchronous Git commands block the main event loop. Only an interactive
// caller needs a separate timer. No repository data goes to this worker.
export async function withProgress<T>(
  labels: readonly string[], work: (report?: ReportStage) => Promise<T>
): Promise<T> {
  const { stdin, stdout, stderr, env } = process;
  if (!stdin.isTTY || !stdout.isTTY || !stderr.isTTY || env.CI ||
      env.TERM === 'dumb' || stderr.columns < 40) return work();

  const stage = new Int32Array(new SharedArrayBuffer(4));
  let worker: Worker;
  try {
    worker = new Worker(new URL('./progress-worker.js', import.meta.url), {
      workerData: { stage, labels, start: performance.now() }, execArgv: []
    });
  } catch {
    return work();
  }
  const done = new Promise<void>(resolve => {
    worker.on('error', () => {}); // A display failure must never change the save result.
    worker.once('exit', () => resolve());
  });
  try {
    return await work(value => {
      Atomics.store(stage, 0, value);
      Atomics.notify(stage, 0);
    });
  } finally {
    Atomics.store(stage, 0, -1);
    Atomics.notify(stage, 0);
    // A blocked terminal must not hold the command open after saving.
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>(resolve => {
      timer = setTimeout(() => {
        worker.unref();
        void worker.terminate().catch(() => {});
        resolve();
      }, 300);
    });
    await Promise.race([done, deadline]);
    clearTimeout(timer);
  }
}
