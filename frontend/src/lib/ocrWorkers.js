export function createOcrWorker(key) {
    if (key === 'indraBubble') return new Worker(new URL('../workers/indra.worker.js', import.meta.url), { type: 'module' });
    if (key === 'lighton3BubbleWebgpu') return new Worker(new URL('../workers/lighton3Bubble.worker.js', import.meta.url), { type: 'module' });
    if (key === 'lighton3Webgpu') return new Worker(new URL('../workers/lighton3.worker.js', import.meta.url), { type: 'module' });
    if (key === 'suryaWebgpu') return new Worker(new URL('../workers/surya.worker.js', import.meta.url), { type: 'module' });
    if (key === 'falconWebgpu') return new Worker(new URL('../workers/falcon.worker.js', import.meta.url), { type: 'module' });
    if (key === 'ppocrv6Line') return new Worker(new URL('../workers/ocr.worker.js', import.meta.url), { type: 'module' });
    if (key === 'readernet-yolo') return new Worker(new URL('../workers/detection.worker.js', import.meta.url), { type: 'module' });
    throw new Error(`Moteur de worker non pris en charge : ${key}`);
}
