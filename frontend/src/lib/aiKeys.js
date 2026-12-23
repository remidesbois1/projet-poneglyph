export const GOOGLE_API_KEY_STORAGE_KEY = 'google_api_key';
export const DEEPSEEK_API_KEY_STORAGE_KEY = 'deepseek_api_key';
export const MISTRAL_API_KEY_STORAGE_KEY = 'mistral_api_key';

const AI_KEY_NAMES = [GOOGLE_API_KEY_STORAGE_KEY, DEEPSEEK_API_KEY_STORAGE_KEY, MISTRAL_API_KEY_STORAGE_KEY];

const notify = () => window.dispatchEvent(new Event('storage'));

/** A key lives either in sessionStorage (this tab only) or in localStorage, never in both. */
export function readAiKey(name) {
    // Node's server-side localStorage getter emits an ExperimentalWarning; only browsers hold the key.
    if (typeof window === 'undefined') return '';
    try {
        return (window.sessionStorage.getItem(name) || window.localStorage.getItem(name) || '').trim();
    } catch {
        return '';
    }
}

export function isSessionOnlyAiKey(name) {
    try {
        return Boolean(window.sessionStorage.getItem(name));
    } catch {
        return false;
    }
}

/** Throws when the browser refuses to store the key. */
export function saveAiKey(name, value, { sessionOnly = false } = {}) {
    const [target, other] = sessionOnly
        ? [window.sessionStorage, window.localStorage]
        : [window.localStorage, window.sessionStorage];
    target.setItem(name, value);
    other.removeItem(name);
    notify();
}

/** Throws when the browser refuses access to its storage. */
export function removeAiKey(name) {
    window.sessionStorage.removeItem(name);
    window.localStorage.removeItem(name);
    notify();
}

/** Called at logout: the next person on this computer must not spend the previous user's credit. */
export function clearAiKeys() {
    try {
        AI_KEY_NAMES.forEach(removeAiKey);
    } catch {
        // Storage is unavailable, so no key was stored either.
    }
}
