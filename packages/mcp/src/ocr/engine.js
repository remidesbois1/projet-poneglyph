import { Worker } from 'node:worker_threads';
import { prepareModels } from './models.js';

// The models hold about 1.5 GB of memory: an idle server gives it back.
const IDLE_MS = 10 * 60_000;

/** Starts the OCR thread on first use and queues the readings. */
export function createOcrEngine({ modelsDir, idleMs = IDLE_MS }) {
  const pending = new Map();
  let starting = null;
  let worker = null;
  let nextId = 1;
  let idleTimer = null;
  let progress = null;

  function stop(error) {
    clearTimeout(idleTimer);
    const stopped = worker;
    worker = null;
    starting = null;
    for (const { reject } of pending.values()) reject(error ?? new Error('The OCR engine was stopped.'));
    pending.clear();
    return stopped?.terminate();
  }

  function start() {
    starting ??= (async () => {
      const models = await prepareModels(modelsDir, (message) => { progress = message; });
      progress = 'Loading the OCR models';
      const thread = new Worker(new URL('./worker.js', import.meta.url), {
        workerData: { models },
        execArgv: ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'],
        // The protocol owns stdout: a stray print of a library would corrupt it.
        stdout: true,
      });
      thread.unref();
      worker = thread;
      await new Promise((resolve, reject) => {
        thread.once('error', reject);
        thread.on('message', ({ ready, id, result, error }) => {
          if (ready) return resolve();
          const request = pending.get(id);
          pending.delete(id);
          if (!pending.size) idleTimer = setTimeout(() => stop(), idleMs).unref();
          return error ? request.reject(new Error(`OCR failed: ${error}`)) : request.resolve(result);
        });
      });
      progress = null;
      thread.on('error', (error) => { if (worker === thread) stop(new Error(`The OCR engine crashed: ${error.message}`)); });
      return thread;
    })();
    starting.catch(() => { progress = null; stop(); });
    return starting;
  }

  async function run(message) {
    const thread = await start();
    clearTimeout(idleTimer);
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      thread.postMessage({ id, ...message });
    });
  }

  return {
    readPage: (image) => run({ image }),
    readAreas: (image, areas) => run({ image, areas }),
    /** What the engine is preparing, e.g. a download, or null. */
    preparation: () => progress,
    stop,
  };
}
