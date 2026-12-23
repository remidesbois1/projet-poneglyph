import { browserModelBase } from './browserModels';

// Shared by the worker and its lightweight results page; no runtime imports.
export const LIGHTON3_BUBBLE_MODEL_BASE = process.env.NEXT_PUBLIC_LIGHTON3_BUBBLE_MODEL_BASE ||
    `${browserModelBase('lighton3BubbleWebgpu')}/onnx`;
