// Retry only transient failures. Mutations must keep the same operation key.
export function retryDelay(attempt, retryAfterMs = 0, random = Math.random) {
    return Math.max(retryAfterMs || 0, Math.min(15000, 750 * 2 ** Math.max(0, attempt - 1)) * (0.75 + random() * 0.5));
}
export function abortableDelay(ms, signal) {
    return new Promise((resolve, reject) => {
        const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal.reason || new DOMException('Interrompu.', 'AbortError')); };
        const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
    });
}
export async function retryTransient(operation, { signal, wait = abortableDelay, random = Math.random, now = Date.now } = {}) {
    for (let attempt = 1; ; attempt++) {
        signal?.throwIfAborted();
        try { return await operation(); } catch (error) {
            const status = error.response?.status;
            const retryable = status === 429 || [502, 503, 504].includes(status) || (!status && error.code === 'ERR_NETWORK');
            const reason = error.response?.data?.code;
            if (!retryable || attempt >= 3 || ['batch_disabled', 'migration_required'].includes(reason)) throw error;
            const header = error.response?.headers?.['retry-after'];
            const after = header == null ? 0 : Number.isFinite(Number(header)) ? Number(header) * 1000 : Math.max(0, Date.parse(header) - now());
            // A long quota wait stays visible; never retry earlier than Retry-After.
            if (!Number.isFinite(after) || after > 30000) throw error;
            await wait(retryDelay(attempt, after, random), signal);
        }
    }
}
