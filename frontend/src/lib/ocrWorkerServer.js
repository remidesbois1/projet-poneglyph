/**
 * Message protocol shared by the WebGPU OCR workers: one request at a time, real cancellation,
 * and a `fatal` error when the GPU device is lost (the page then discards the worker).
 */
export function serveOcrEngine(engine, modelKey, { beforeRun } = {}) {
    const controllers = new Map();
    let queue = Promise.resolve();
    let watchedDevice = null;

    const watchDevice = () => {
        if (!engine.device || engine.device === watchedDevice) return;
        watchedDevice = engine.device;
        engine.device.lost.then(({ reason }) => {
            if (reason !== 'destroyed') {
                self.postMessage({ status: 'error', fatal: true, error: 'La carte graphique a cessé de répondre. Rechargez le modèle.' });
            }
        });
    };

    self.addEventListener('message', ({ data }) => {
        if (data.type === 'cancel') { controllers.get(data.requestId)?.abort(); return; }
        const controller = data.type === 'run' ? new AbortController() : null;
        if (controller) controllers.set(data.requestId, controller);
        queue = queue.then(async () => {
            try {
                if (data.type === 'init') {
                    await engine.load(info => self.postMessage({ status: 'download_progress', ...info }), data.options);
                    watchDevice();
                    self.postMessage({ status: 'ready', modelKey, gpu: engine.gpuName });
                } else if (data.type === 'run') {
                    controller.signal.throwIfAborted();
                    beforeRun?.(data);
                    const result = await engine.recognize(data.imageBitmap || data.imageBlob,
                        text => self.postMessage({ status: 'stream', text, requestId: data.requestId }),
                        { signal: controller.signal });
                    self.postMessage({ status: 'complete', requestId: data.requestId, ...result });
                } else if (data.type === 'dispose') {
                    await engine.dispose();
                    self.postMessage({ status: 'disposed' });
                }
            } catch (error) {
                self.postMessage({ status: 'error', requestId: data.requestId,
                    error: error?.message || String(error), detail: error?.stack || String(error),
                    cancelled: controller?.signal.aborted || false });
            } finally {
                data.imageBitmap?.close();
                if (controller) controllers.delete(data.requestId);
            }
        });
    });
}
