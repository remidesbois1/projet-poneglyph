import { beginOcrOperation } from './ocrResourceOwnership';
import { createAbortError } from './searchRequestLifecycle';

/**
 * Starts a model worker and owns its whole life: loading, requests, cancellation and failure.
 * A worker that fails to start, to load or loses its GPU is terminated, so the caller can only
 * start a fresh one. Throws while a chapter batch owns the local resources.
 */
export function startModelWorker(createWorker, { modelKey, onProgress = () => {}, onFailure = () => {} } = {}) {
    const releaseLoad = beginOcrOperation();
    let worker;
    try { worker = createWorker(); } catch (error) { releaseLoad(); throw error; }

    const runs = new Map();
    let status = 'loading';
    let loading;
    const ready = new Promise((resolve, reject) => { loading = { resolve, reject }; });
    ready.catch(() => {}); // Callers that only follow the state do not have to handle the rejection.

    const stop = (error = createAbortError()) => {
        if (status === 'stopped') return;
        status = 'stopped';
        worker.terminate();
        releaseLoad();
        loading.reject(error);
        for (const run of [...runs.values()]) run.reject(error);
    };
    const fail = (message) => {
        if (status === 'stopped') return;
        const error = new Error(message || 'Le moteur de lecture n’a pas pu démarrer.');
        stop(error);
        onFailure(error);
    };

    worker.addEventListener('message', ({ data }) => {
        if (status === 'stopped') return;
        if (data.fatal || (data.status === 'error' && !data.requestId)) fail(data.error);
        else if (data.status === 'download_progress') { if (status === 'loading') onProgress(data); }
        else if (data.status === 'ready') { status = 'ready'; releaseLoad(); loading.resolve(); }
        else if (data.status === 'complete') runs.get(data.requestId)?.resolve(data);
        else if (data.status === 'error') runs.get(data.requestId)?.reject(new Error(data.error || 'La lecture a échoué.'));
    });
    worker.addEventListener('error', event => fail(event.message));
    worker.postMessage({ type: 'init', modelKey });

    /** Sends one request (bitmaps are transferred) and resolves with the worker's `complete` message. */
    const run = (payload, { signal } = {}) => new Promise((resolve, reject) => {
        const refuse = (error) => { payload.imageBitmap?.close(); reject(error); };
        if (signal?.aborted) return refuse(createAbortError());
        if (status !== 'ready') return refuse(new Error('Le modèle n’est pas chargé.'));

        const requestId = crypto.randomUUID();
        let release;
        const settle = callback => (value) => {
            runs.delete(requestId);
            signal?.removeEventListener('abort', cancel);
            release();
            callback(value);
        };
        const request = { resolve: settle(resolve), reject: settle(reject) };
        const cancel = () => {
            worker.postMessage({ type: 'cancel', requestId });
            request.reject(createAbortError());
        };
        try {
            release = beginOcrOperation();
            worker.postMessage({ type: 'run', requestId, ...payload }, payload.imageBitmap ? [payload.imageBitmap] : []);
        } catch (error) { release?.(); return refuse(error); }
        runs.set(requestId, request);
        signal?.addEventListener('abort', cancel, { once: true });
    });

    return { ready, run, stop, isBusy: () => status === 'loading' || runs.size > 0 };
}
