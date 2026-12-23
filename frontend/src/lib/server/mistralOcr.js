import { MISTRAL_IMAGE_MAX_BYTES, MISTRAL_MODEL, MISTRAL_TIMEOUT_MS } from '../mistralConfig';
import { createVisionOcrHandler } from './visionOcrHandler';

const MISTRAL = Object.freeze({
    name: 'Mistral',
    answerName: 'GLM',
    endpoint: 'https://api.mistral.ai/v1/chat/completions',
    keyHeader: 'x-mistral-api-key',
    model: MISTRAL_MODEL,
    imageMaxBytes: MISTRAL_IMAGE_MAX_BYTES,
    timeoutMs: MISTRAL_TIMEOUT_MS,
    upstreamErrors: {
        400: 'Requête Mistral refusée.',
        401: 'Clé API Mistral invalide.',
        402: 'Crédits Mistral insuffisants.',
        403: 'Accès Mistral refusé.',
        404: 'Modèle Mistral indisponible.',
        429: 'Quota Mistral dépassé.',
    },
    // GLM follows pixel coordinates, not normalized ones.
    buildPayload: ({ prompt, image }, { width, height }) => ({
        messages: [{ role: 'user', content: [
            { type: 'text', text: `${prompt}\nReturn a JSON object with a bubbles array; bbox order is [x1,y1,x2,y2] in pixel coordinates of the provided image: it is exactly ${width} pixels wide and ${height} pixels tall, [0,0] is the top-left corner and [${width},${height}] is the bottom-right corner. Never normalize coordinates.` },
            { type: 'image_url', image_url: image },
        ] }],
        reasoning_effort: 'low',
    }),
});

export const createMistralOcrHandler = (options) => createVisionOcrHandler(MISTRAL, options);
