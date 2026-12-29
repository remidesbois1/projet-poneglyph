import * as ort from 'onnxruntime-web';
import { browserModelFile } from '../lib/browserModels';
import { downloadModel } from '../lib/modelDownload';
import { readPage } from '../lib/readerNet';

ort.env.wasm.wasmPaths = new URL('/onnx/', self.location.origin).href;

const MODEL_FILES = ['bubble_detector.onnx', 'panel_detector.onnx', 'ordering.onnx']
    .map(path => browserModelFile('readernet-reading-order', path));

let models = null;
const activeRequestIds = new Set();
const cancelledRequestIds = new Set();

async function loadModels() {
    if (models) return;
    const totalBytes = MODEL_FILES.reduce((sum, file) => sum + file.bytes, 0);
    const sessions = [];
    let loadedBytes = 0;
    for (const { url, ...file } of MODEL_FILES) {
        const model = await downloadModel(url, {
            ...file,
            onProgress: progress => self.postMessage({
                status: 'download_progress',
                progress: (loadedBytes + file.bytes * progress / 100) / totalBytes * 100,
            }),
        });
        sessions.push(await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }));
        loadedBytes += file.bytes;
    }
    // The three models only work together: a partial load would silently lose the reading order.
    const [bubbleSession, panelSession, orderingSession] = sessions;
    models = { ort, bubbleSession, panelSession, orderingSession };
}

self.addEventListener('message', async (event) => {
    const { type, requestId, imageBlob, debug = false } = event.data;

    if (type === 'cancel') {
        if (activeRequestIds.has(requestId)) cancelledRequestIds.add(requestId);
        return;
    }

    if (type === 'init') {
        try {
            await loadModels();
            self.postMessage({ status: 'ready' });
        } catch (error) {
            self.postMessage({ status: 'error', error: error?.message || String(error) });
        }
        return;
    }

    if (type === 'run') {
        if (!models) {
            self.postMessage({ status: 'error', requestId, error: 'Le détecteur de bulles n’est pas chargé.' });
            return;
        }
        activeRequestIds.add(requestId);
        let bitmap;
        try {
            bitmap = await createImageBitmap(imageBlob);
            const { boxes, debug: details } = await readPage(models, bitmap, { debug });
            if (cancelledRequestIds.has(requestId)) return;
            self.postMessage({ status: 'complete', requestId, boxes, debug: details });
        } catch (err) {
            if (cancelledRequestIds.has(requestId)) return;
            console.error("[Worker] Run Error:", err);
            self.postMessage({ status: 'error', requestId, error: err.message });
        } finally {
            bitmap?.close();
            activeRequestIds.delete(requestId);
            cancelledRequestIds.delete(requestId);
        }
    }
});
