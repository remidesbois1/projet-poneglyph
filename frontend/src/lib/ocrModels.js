import registry from '@poneglyph/shared/model-registry.json';
import { DEEPSEEK_LABEL } from './deepseekConfig';
import { GLM_LABEL } from './mistralConfig';

export const OCR_RUNTIME_LABELS = Object.freeze({
    browser: 'Navigateur',
    local: 'Local',
    cloud: 'Cloud',
});

const defineModel = (key, fields) => Object.freeze({ key, sandbox: true, ...fields });

/**
 * Every OCR model known to the annotation editor, in display order.
 * - `scope: 'bubble'` reads one bubble crop (page OCR and hand-drawn boxes).
 * - `scope: 'page'` reads the whole page and returns text with its own boxes; the page
 *   pipeline rallies them onto the YOLO detector, whose geometry and reading order win.
 * - `lifecycle` (not to be confused with the loading `status` of useOcrModels):
 *   `default` is preselected, `alternative` is supported, `experimental` may be dropped without a
 *   replacement, `retired` has a better successor and is no longer offered for new annotations.
 * Names follow "<family> <version>[ BBox]"; where a model runs is `runtime`, never the name.
 */
export const OCR_MODELS = Object.freeze({
    indraBubble: defineModel('indraBubble', { name: 'Indra OCR', lifecycle: 'default', scope: 'bubble', runtime: 'browser', engine: 'onnx', size: '6 Mo' }),
    // Succeeded by Indra OCR (lower CER on the same test set). The chapter batch still uses it as an independent voter.
    ppocrv6Line: defineModel('ppocrv6Line', { name: 'PP-OCRv6', lifecycle: 'retired', scope: 'bubble', runtime: 'browser', engine: 'onnx', size: '87 Mo' }),
    lighton3BubbleWebgpu: defineModel('lighton3BubbleWebgpu', { name: 'LightOnOCR 3', lifecycle: 'alternative', scope: 'bubble', runtime: 'browser', engine: 'onnx', size: '1,7 Go', preserveTranscript: true }),
    suryaWebgpu: defineModel('suryaWebgpu', { name: 'Surya OCR 2', lifecycle: 'alternative', scope: 'bubble', runtime: 'browser', engine: 'onnx', size: '1,3 Go' }),
    falconWebgpu: defineModel('falconWebgpu', { name: 'Falcon OCR', lifecycle: 'experimental', scope: 'bubble', runtime: 'browser', engine: 'onnx', size: '620 Mo' }),
    poneglyphLocal: defineModel('poneglyphLocal', { name: 'LightOnOCR 2', lifecycle: 'alternative', scope: 'bubble', runtime: 'local', engine: 'tauri', localModel: 'text', size: '2 Go' }),
    suryaLocal: defineModel('suryaLocal', { name: 'Surya OCR 2', lifecycle: 'alternative', scope: 'bubble', runtime: 'local', engine: 'tauri', localModel: 'surya', size: '1,3 Go' }),
    lighton3Webgpu: defineModel('lighton3Webgpu', { name: 'LightOnOCR 3 BBox', lifecycle: 'alternative', scope: 'page', runtime: 'browser', engine: 'onnx', size: '1,7 Go', preserveTranscript: true }),
    lighton2BboxLocal: defineModel('lighton2BboxLocal', { name: 'LightOnOCR 2 BBox', lifecycle: 'alternative', scope: 'page', runtime: 'local', engine: 'tauri', localModel: 'bbox', size: '2 Go' }),
    suryaBboxLocal: defineModel('suryaBboxLocal', { name: 'Surya OCR 2 BBox', lifecycle: 'alternative', scope: 'page', runtime: 'local', engine: 'tauri', localModel: 'suryaBbox', size: '1,3 Go' }),
    geminiPage: defineModel('geminiPage', { name: 'Gemini', lifecycle: 'alternative', scope: 'page', runtime: 'cloud', engine: 'gemini', configKey: 'model_ocr', sandbox: false }),
    chatgptPage: defineModel('chatgptPage', { name: 'ChatGPT', lifecycle: 'alternative', scope: 'page', runtime: 'cloud', engine: 'chatgpt', configKey: 'model_chatgpt_ocr' }),
    deepseekPage: defineModel('deepseekPage', { name: DEEPSEEK_LABEL, lifecycle: 'alternative', scope: 'page', runtime: 'cloud', engine: 'deepseek' }),
    glmPage: defineModel('glmPage', { name: GLM_LABEL, lifecycle: 'alternative', scope: 'page', runtime: 'cloud', engine: 'mistral' }),
});

export const DEFAULT_OCR_MODEL_KEYS = Object.freeze(
    Object.values(OCR_MODELS).filter(model => model.lifecycle === 'default').map(model => model.key)
);

/** Download size of the bubble detector (bubbles, panels and reading order), e.g. "23 Mo". */
export const DETECTION_DOWNLOAD_LABEL = `${Math.round(
    Object.values(registry.models['readernet-reading-order'].browser.files).reduce((sum, file) => sum + file.bytes, 0) / 1e6
)} Mo`;

/** Retired models are never offered; the sandbox never offered Gemini page reading. */
export function isSelectableOcrModel(model, isSandbox = false) {
    return Boolean(model && model.lifecycle !== 'retired' && (!isSandbox || model.sandbox));
}

/** `gemini-3.1-flash-lite` → `Gemini 3.1 Flash Lite`, `gpt-5.6-luna` → `GPT-5.6 Luna`. */
export function formatProviderModelName(modelId) {
    const [family, ...rest] = String(modelId || '').trim().split('-').filter(Boolean);
    if (!family) return '';
    const capitalize = token => token.charAt(0).toUpperCase() + token.slice(1);
    if (family.toLowerCase() === 'gpt') {
        const [version, ...variant] = rest;
        return [version ? `GPT-${version}` : 'GPT', ...variant.map(capitalize)].join(' ');
    }
    return [family, ...rest].map(capitalize).join(' ');
}

export function getOcrModelName(model, aiModelConfig = null) {
    const configuredModel = model.configKey ? aiModelConfig?.[model.configKey] : null;
    return configuredModel ? formatProviderModelName(configuredModel) : model.name;
}

export function getOcrModelLabel(model, aiModelConfig = null) {
    return `${getOcrModelName(model, aiModelConfig)} · ${OCR_RUNTIME_LABELS[model.runtime]}`;
}
