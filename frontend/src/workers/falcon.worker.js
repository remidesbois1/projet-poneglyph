import { FalconWebGPU } from '../lib/falconWebgpu';
import { serveOcrEngine } from '../lib/ocrWorkerServer';

serveOcrEngine(new FalconWebGPU(), 'falconWebgpu');
