import { Lighton3WebGPU } from '../lib/lighton3Webgpu';
import { serveOcrEngine } from '../lib/ocrWorkerServer';

serveOcrEngine(new Lighton3WebGPU(), 'lighton3Webgpu');
