import { SuryaWebGPU } from '../lib/suryaWebgpu';

const engine = new SuryaWebGPU();
let queue = Promise.resolve();
self.addEventListener('message', ({ data }) => {
    queue = queue.catch(() => undefined).then(async () => {
        try {
            if (data.type === 'init') {
                await engine.load(info => self.postMessage({ status: 'download_progress', ...info }), data.options);
                self.postMessage({ status: 'ready', modelKey: 'suryaWebgpu', gpu: engine.gpuName });
            } else if (data.type === 'run') {
                if (data.options) {
                    // These knobs do not change the loaded model or precision.
                    if (data.options.tokenBatch !== undefined) engine.options.tokenBatch = data.options.tokenBatch;
                    if (data.options.gemv !== undefined) engine.options.gemv = data.options.gemv;
                    if (data.options.fusedMlp !== undefined) engine.options.fusedMlp = data.options.fusedMlp;
                    if (data.options.prefillChunk !== undefined) engine.options.prefillChunk = data.options.prefillChunk;
                }
                const result = await engine.recognize(data.imageBitmap || data.imageBlob,
                    text => self.postMessage({ status: 'stream', text, requestId: data.requestId }));
                self.postMessage({ status: 'complete', requestId: data.requestId, ...result });
            } else if (data.type === 'dispose') await engine.dispose();
        } catch (error) {
            self.postMessage({ status: 'error', requestId: data.requestId, error: error?.message || String(error), detail: error?.stack || String(error) });
        }
    });
});
