import { OCR_MODELS } from '@/lib/ocrModels';
import { DEFAULT_PROMPTS } from '@/lib/promptConfig';

/**
 * The four desktop models. `suffix` names their fields in the context:
 * '' → localModelStatus, 'Text' → localTextModelStatus, 'Surya' → localSuryaModelStatus…
 *
 * `prompt` is the one the weights were fine-tuned with, taken from packages/shared and never
 * from the editable prompts of the database: it is part of the model. LightOn BBox was trained
 * on the image alone and ignores it, but the 1.0.x apps require the argument.
 *
 * Only commands and arguments known to the 1.0.1 app are listed here.
 */
export const LOCAL_OCR_MODELS = Object.freeze([
    { suffix: '', modelKey: 'bbox', model: OCR_MODELS.lighton2BboxLocal, run: 'run_local_ocr', runArgs: { model_key: 'bbox' }, prompt: '', readsPage: true },
    { suffix: 'Text', modelKey: 'base', model: OCR_MODELS.poneglyphLocal, run: 'run_local_text_ocr', runArgs: {}, prompt: DEFAULT_PROMPTS.ocr_lighton_bubble.trim(), readsPage: false },
    { suffix: 'Surya', modelKey: 'surya', model: OCR_MODELS.suryaLocal, run: 'run_local_surya_ocr', runArgs: {}, prompt: DEFAULT_PROMPTS.ocr_surya_bubble.trim(), readsPage: false },
    { suffix: 'SuryaBBox', modelKey: 'surya_bbox', model: OCR_MODELS.suryaBboxLocal, run: 'run_local_ocr', runArgs: { model_key: 'surya_bbox' }, prompt: DEFAULT_PROMPTS.ocr_page_bbox_training_lines.trim(), readsPage: true },
].map(Object.freeze));

export const INITIAL_MODEL_STATUS = Object.freeze({
    installed: false,
    loaded: false,
    loading: false,
    ready: false,
    model_dir: '',
    error: null,
    last_inference_error: null,
    device: null,
    dtype: null,
    requested_backend: null,
    active_backend: null,
    backend_fallback_reason: null,
    optimized_engine_error: null,
    download: null,
});

/**
 * The 1.0.x apps report a failed inference as a model error and refuse the model until they
 * restart, although it is still loaded and answers the next call. Readiness only depends on
 * the weights being verified and in memory.
 */
export function normalizeLocalModelStatus(status) {
    const ready = Boolean(status.installed && status.loaded && !status.loading && !status.integrity_error);
    return {
        ...INITIAL_MODEL_STATUS,
        ...status,
        ready,
        error: ready ? null : status.integrity_error || status.error || null,
        last_inference_error: status.last_inference_error || (ready ? status.error : null) || null,
    };
}

function downloadProgress(download) {
    if (!download?.total_bytes) return null;
    return Math.min(100, (Number(download.downloaded_bytes || 0) / Number(download.total_bytes)) * 100);
}

/** Context fields describing one model. `busy` holds the calls started from this page. */
export function localModelFields({ suffix }, status, busy = {}) {
    const download = status.download || null;
    return {
        [`local${suffix}ModelStatus`]: status,
        [`isDownloadingLocal${suffix}Model`]: Boolean(busy.download || download?.active),
        [`local${suffix}DownloadState`]: download,
        [`local${suffix}DownloadProgress`]: downloadProgress(download),
        [`isLoadingLocal${suffix}Model`]: Boolean(busy.load),
        [`isLocal${suffix}Inferencing`]: Boolean(busy.run),
    };
}

/** Context actions of one model. */
export function localModelActions({ suffix }, { download, load, unload, run }) {
    return {
        [`downloadLocal${suffix}Model`]: download,
        [`loadLocal${suffix}Model`]: load,
        [`unloadLocal${suffix}Model`]: unload,
        [`runLocal${suffix}OcrBlob`]: run,
    };
}
