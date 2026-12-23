import { getAiModelConfig } from './aiModelConfig';
import { getPrompt } from './promptConfig';
import { prepareChatGptImage } from './chatGptImage';
import { blobToBase64, invokeDesktopCommand, resolveDesktopInvoke } from './desktopShell';
import { ASTRA_DESCRIPTION_MODEL, ASTRA_REASONING_EFFORT, parsePageDescription } from '@poneglyph/shared/page-description';

const CHATGPT_AUTH_EVENT = 'poneglyph:chatgpt-auth-changed';
/**
 * The desktop app reaches ChatGPT through an endpoint OpenAI does not document as a public
 * API. Building the site with this variable set to "false" withdraws the feature from every
 * installed app.
 */
const CHATGPT_DESKTOP_ENABLED = process.env.NEXT_PUBLIC_CHATGPT_DESKTOP_ENABLED !== 'false';

async function invokeDesktop(command, args = {}) {
    if (!CHATGPT_DESKTOP_ENABLED) throw new Error('La connexion ChatGPT est désactivée pour le moment.');
    const invoke = await resolveDesktopInvoke();
    if (!invoke) throw new Error('Commande disponible uniquement dans Poneglyph Desktop.');
    return invokeDesktopCommand(invoke, command, args);
}

function base64Url(bytes) {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return window.btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Only the 1.0.x apps read these values: newer ones create their own and ignore them. */
async function createPkce() {
    const verifierBytes = new Uint8Array(64);
    const stateBytes = new Uint8Array(32);
    window.crypto.getRandomValues(verifierBytes);
    window.crypto.getRandomValues(stateBytes);
    const codeVerifier = base64Url(verifierBytes);
    const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
    return {
        code_verifier: codeVerifier,
        code_challenge: base64Url(new Uint8Array(digest)),
        oauth_state: base64Url(stateBytes),
    };
}

export async function getChatGptStatus() {
    try {
        const status = await invokeDesktop('get_chatgpt_auth_status');
        return { available: true, ...status };
    } catch {
        return { available: false, connected: false, model: 'gpt-5.6-luna' };
    }
}

export async function loginChatGpt() {
    const status = await invokeDesktop('chatgpt_login', await createPkce());
    window.dispatchEvent(new CustomEvent(CHATGPT_AUTH_EVENT, { detail: status }));
    return { available: true, ...status };
}

export async function logoutChatGpt() {
    const status = await invokeDesktop('chatgpt_logout');
    window.dispatchEvent(new CustomEvent(CHATGPT_AUTH_EVENT, { detail: status }));
    return { available: true, ...status };
}

export async function runChatGptPageOcr(imageBlob, options = {}) {
    if (!(imageBlob instanceof Blob)) throw new Error('Image OCR manquante.');
    const config = await getAiModelConfig();
    const model = options.model || config.model_chatgpt_ocr;
    const fastMode = options.fastMode ?? config.chatgpt_fast_mode;
    const reasoningEffort = options.reasoningEffort || config.chatgpt_reasoning_effort;
    const prompt = options.prompt || await getPrompt('ocr_page_bbox');
    const chatGptImage = await prepareChatGptImage(imageBlob);
    return invokeDesktop('run_chatgpt_page_ocr', {
        image_bytes_base64: await blobToBase64(chatGptImage),
        mime_type: chatGptImage.type,
        model,
        fast_mode: Boolean(fastMode),
        reasoning_effort: reasoningEffort,
        prompt,
    });
}

export async function runChatGptPageDescription(imageBlob, options = {}) {
    if (!(imageBlob instanceof Blob) || !imageBlob.size) throw new Error('Image originale manquante.');
    const prompt = options.prompt || `${await getPrompt('page_description', { seriesTitle: options.seriesTitle })}\n\n${await getPrompt('strict_json_suffix')}`;
    const chatGptImage = await prepareChatGptImage(imageBlob);
    const response = await invokeDesktop('run_chatgpt_page_description', {
        image_bytes_base64: await blobToBase64(chatGptImage),
        mime_type: chatGptImage.type,
        model: ASTRA_DESCRIPTION_MODEL,
        reasoning_effort: ASTRA_REASONING_EFFORT,
        prompt,
    });
    return parsePageDescription(response.text);
}

export function subscribeToChatGptAuth(listener) {
    const handler = (event) => listener(event.detail);
    window.addEventListener(CHATGPT_AUTH_EVENT, handler);
    return () => window.removeEventListener(CHATGPT_AUTH_EVENT, handler);
}
