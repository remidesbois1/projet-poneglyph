import { SuryaWebGPU } from '../lib/suryaWebgpu';
import { serveOcrEngine } from '../lib/ocrWorkerServer';

const engine = new SuryaWebGPU();
// These knobs do not change the loaded model or its precision.
const RUN_OPTIONS = ['tokenBatch', 'gemv', 'fusedMlp', 'prefillChunk'];

serveOcrEngine(engine, 'suryaWebgpu', {
    beforeRun({ options = {} }) {
        for (const name of RUN_OPTIONS) if (options[name] !== undefined) engine.options[name] = options[name];
    },
});
