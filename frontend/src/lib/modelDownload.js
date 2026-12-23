import { MODEL_HUB_ORIGIN, isPinnedModelUrl } from './browserModels';

const CHUNK_SIZE = 4 * 1024 * 1024;
const CACHE_NAME = 'poneglyph-model-parts-v1';
const PART_PARAM = '__poneglyph_part';
const INACTIVITY_MS = 30_000;

/** Frees the parts of revisions the registry no longer pins, and of an older version of this same file. */
async function purgeStaleParts(cache, url, checksum) {
    const directory = url.slice(0, url.lastIndexOf('/') + 1);
    for (const request of await cache.keys()) {
        const entry = new URL(request.url);
        const part = entry.searchParams.get(PART_PARAM);
        entry.searchParams.delete(PART_PARAM);
        const stale = entry.href === url
            ? !part?.startsWith(`${checksum}-`)
            : entry.origin === MODEL_HUB_ORIGIN && !entry.href.startsWith(directory) && !isPinnedModelUrl(entry.href);
        if (stale) await cache.delete(request);
    }
}

// `fetch` reports every network failure as an untranslated TypeError.
const explain = (error) => (error instanceof TypeError
    ? new Error('Serveur de modèles injoignable. Vérifiez votre connexion.', { cause: error }) : error);

/** Small companion file of a model (manifest, tokenizer). The HTTP cache is enough for these. */
export async function fetchModelJson(url) {
    const response = await fetch(url).catch(error => { throw explain(error); });
    if (!response.ok) throw new Error(`Fichier de modèle introuvable : ${url.split('/').pop()} (HTTP ${response.status}).`);
    return response.json();
}

// Small range requests can resume independently, including after a page reload.
export async function downloadModel(url, { bytes, sha256, onProgress = () => {},
    fetchImpl = globalThis.fetch, cacheStorage = globalThis.caches,
    chunkSize = CHUNK_SIZE, concurrency = 4, inactivityMs = INACTIVITY_MS } = {}) {
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('Taille du modèle invalide.');
    const output = new Uint8Array(bytes);
    const count = Math.ceil(bytes / chunkSize);
    const progress = new Float64Array(count);
    const controller = new AbortController();
    const cache = await cacheStorage?.open(CACHE_NAME).catch(() => null);
    const checksum = sha256 || String(bytes);
    if (cache) await purgeStaleParts(cache, new URL(url).href, checksum).catch(() => {});
    let lastUpdate = 0;
    const report = (force = false) => {
        const now = performance.now();
        if (force || now - lastUpdate >= 150) {
            lastUpdate = now;
            onProgress(Math.min(99, progress.reduce((a, b) => a + b, 0) / bytes * 100));
        }
    };
    const keyFor = index => {
        const key = new URL(url);
        key.searchParams.set(PART_PARAM, `${checksum}-${chunkSize}-${index}`);
        return key.href;
    };
    const store = index => {
        const start = index * chunkSize;
        return cache?.put(keyFor(index), new Response(output.subarray(start, Math.min(bytes, start + chunkSize)))).catch(() => {});
    };
    const read = async (response, start, expected, index, onData) => {
        if (!response.body) throw new Error('Flux de téléchargement indisponible.');
        const reader = response.body.getReader();
        let received = 0;
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                if (received + value.length > expected) throw new Error('Réponse du serveur trop longue.');
                output.set(value, start + received);
                received += value.length;
                onData();
                progress[index] = received;
                report();
            }
            if (received !== expected) throw new Error('Téléchargement incomplet.');
        } finally { await reader.cancel().catch(() => {}); }
    };
    const part = async index => {
        const start = index * chunkSize;
        const end = Math.min(bytes, start + chunkSize) - 1;
        const expected = end - start + 1;
        const key = keyFor(index);
        const cached = await cache?.match(key).catch(() => null);
        if (cached) {
            const data = new Uint8Array(await cached.arrayBuffer());
            if (data.length === expected) {
                output.set(data, start); progress[index] = expected; report(); return false;
            }
            await cache.delete(key).catch(() => {});
        }
        for (let attempt = 0; attempt < 3; attempt++) {
            // A slow but steady download never expires; only a silent connection does.
            const stalled = new AbortController();
            let timer;
            const keepAlive = () => {
                clearTimeout(timer);
                timer = setTimeout(() => stalled.abort(new Error('Le téléchargement du modèle ne progresse plus.')), inactivityMs);
            };
            keepAlive();
            try {
                const response = await fetchImpl(url, {
                    headers: { Range: `bytes=${start}-${end}` },
                    signal: AbortSignal.any([controller.signal, stalled.signal]),
                });
                // A server without range support is read once, before starting parallel requests.
                if (response.status === 200 && index === 0) {
                    await read(response, 0, bytes, 0, keepAlive);
                    for (let i = 0; i < count; i++) await store(i);
                    return true;
                }
                if (response.status !== 206) {
                    await response.body?.cancel();
                    throw new Error(`Téléchargement HTTP ${response.status}.`);
                }
                const range = response.headers.get('content-range');
                if (range && range !== `bytes ${start}-${end}/${bytes}`) {
                    await response.body?.cancel();
                    throw new Error('Le serveur a renvoyé un bloc incorrect.');
                }
                await read(response, start, expected, index, keepAlive);
                await store(index);
                return false;
            } catch (error) {
                progress[index] = 0;
                if (controller.signal.aborted) throw error;
                if (attempt === 2) throw explain(error);
            } finally { clearTimeout(timer); }
        }
    };
    try {
        const complete = await part(0);
        if (!complete) {
            let next = 1;
            await Promise.all(Array.from({ length: Math.min(concurrency, count - 1) }, async () => {
                while (next < count) await part(next++);
            }));
        }
        if (sha256) {
            const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', output));
            const actual = Array.from(hash, value => value.toString(16).padStart(2, '0')).join('');
            if (actual !== sha256) {
                await Promise.all(Array.from({ length: count }, (_, i) => cache?.delete(keyFor(i)).catch(() => {})));
                throw new Error('Empreinte du modèle incorrecte. Relancez le chargement.');
            }
        }
        report(true);
        return output;
    } catch (error) {
        controller.abort();
        throw error;
    }
}
