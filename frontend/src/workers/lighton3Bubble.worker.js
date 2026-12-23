import { Lighton3BubbleWebGPU } from '../lib/lighton3BubbleWebgpu';
import { serveOcrEngine } from '../lib/ocrWorkerServer';

serveOcrEngine(new Lighton3BubbleWebGPU(), 'lighton3BubbleWebgpu');
