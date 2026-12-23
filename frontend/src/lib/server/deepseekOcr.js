import { DEEPSEEK_IMAGE_MAX_BYTES, DEEPSEEK_MODEL, DEEPSEEK_TIMEOUT_MS } from '../deepseekConfig';
import { createVisionOcrHandler } from './visionOcrHandler';

const DEEPSEEK = Object.freeze({
    name: 'DeepSeek',
    endpoint: 'https://api.deepseek.com/chat/completions',
    keyHeader: 'x-deepseek-api-key',
    model: DEEPSEEK_MODEL,
    imageMaxBytes: DEEPSEEK_IMAGE_MAX_BYTES,
    timeoutMs: DEEPSEEK_TIMEOUT_MS,
    upstreamErrors: {
        400: 'DeepSeek a refusé la requête. Vérifiez le format de l’image.',
        401: 'Clé API DeepSeek invalide. Vérifiez-la dans les réglages API.',
        402: 'Solde DeepSeek insuffisant. Rechargez votre compte DeepSeek.',
        403: 'Accès au modèle DeepSeek refusé pour cette clé.',
        404: 'Le modèle DeepSeek configuré est indisponible.',
        429: 'Limite de requêtes DeepSeek atteinte. Réessayez dans quelques instants.',
    },
    buildPayload: ({ prompt, image }) => ({
        messages: [{ role: 'user', content: [
            { type: 'text', text: `${prompt}\nReturn a JSON object with a bubbles array; bbox order is [x1,y1,x2,y2], normalized to 0-1000.` },
            { type: 'image_url', image_url: { url: image, detail: 'original' } },
        ] }],
        thinking: { type: 'disabled' },
    }),
});

export const createDeepSeekOcrHandler = (options) => createVisionOcrHandler(DEEPSEEK, options);
