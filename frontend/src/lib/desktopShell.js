/**
 * Access to the Poneglyph Desktop shell and to the version of its command contract.
 * The site is deployed more often than the app is updated: every command added after
 * 1.0.1 must be treated as optional here.
 */

/** Protocol of the 1.0.x apps, released before they could report one. */
export const LEGACY_DESKTOP_PROTOCOL = 1;
/** Oldest protocol this site still works with. Raise it only when support is really dropped. */
export const MIN_DESKTOP_PROTOCOL = 1;
/** First protocol able to release loaded models (`unload_local_ocr_models`). */
export const UNLOAD_DESKTOP_PROTOCOL = 2;
export const DESKTOP_RELEASES_URL = 'https://github.com/remidesbois1/projet-poneglyph/releases';

const UPDATE_REQUIRED_MESSAGE = 'Cette action n’existe pas dans votre version de Poneglyph Desktop. Mettez l’application à jour.';

/**
 * Resolves the Tauri `invoke` function, or null in a plain browser. `waitMs` leaves time
 * for the shell to inject its bridge during the first page load.
 */
export async function resolveDesktopInvoke({ waitMs = 0 } = {}) {
    if (typeof window === 'undefined') return null;
    const { invoke, isTauri } = await import('@tauri-apps/api/core');
    const isAvailable = () => isTauri() || Boolean(window.__TAURI_INTERNALS__);
    for (let elapsed = 0; elapsed < waitMs && !isAvailable(); elapsed += 100) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return isAvailable() ? invoke : null;
}

export function getDesktopErrorMessage(error) {
    return error?.message || String(error);
}

/** Tauri rejects a command unknown to the installed app with one of these messages. */
export function isMissingDesktopCommand(error) {
    return /command \S+ not found|not allowed\. command not found|not allowed by acl/i.test(getDesktopErrorMessage(error));
}

/** Calls a command and explains in French when the installed app is too old to know it. */
export async function invokeDesktopCommand(invoke, command, args = {}) {
    try {
        return await invoke(command, args);
    } catch (error) {
        throw isMissingDesktopCommand(error) ? new Error(UPDATE_REQUIRED_MESSAGE, { cause: error }) : error;
    }
}

/** Version of the installed app. Apps older than `get_desktop_info` count as protocol 1. */
export async function getDesktopInfo(invoke) {
    try {
        const info = await invoke('get_desktop_info');
        return {
            appVersion: info.app_version,
            protocolVersion: info.protocol_version,
            localOriginEnabled: info.local_origin_enabled,
        };
    } catch (error) {
        if (!isMissingDesktopCommand(error)) throw error;
        return { appVersion: null, protocolVersion: LEGACY_DESKTOP_PROTOCOL, localOriginEnabled: true };
    }
}

/** Null when the app can be used with this site, otherwise the message to show. */
export function getDesktopUpdateMessage(info, minProtocol = MIN_DESKTOP_PROTOCOL) {
    if (info.protocolVersion >= minProtocol) return null;
    const version = info.appVersion ? ` (${info.appVersion})` : '';
    return `Votre version de Poneglyph Desktop${version} n’est plus compatible avec le site. Installez la dernière version pour utiliser l’OCR local et ChatGPT.`;
}

export async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const chunkSize = 0x8000;
    let binary = '';
    for (let index = 0; index < bytes.length; index += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
    }
    return window.btoa(binary);
}
