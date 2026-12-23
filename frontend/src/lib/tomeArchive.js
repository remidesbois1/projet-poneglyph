import { markDoublePageSpreads } from './pageTypeSlicing';

const PAGE_HEIGHT = 1500;
const THUMBNAIL_HEIGHT = 300;
const IMAGE_FILE = /\.(jpg|jpeg|png|webp|avif|bmp)$/i;

// Browsers without an encoder silently answer with a PNG: only the returned type tells.
const unsupportedTypes = new Set();

export async function encodeCanvas(canvas, { avif, webp, jpeg = 0.9 }, unsupported = unsupportedTypes) {
    for (const [type, quality] of [['image/avif', avif], ['image/webp', webp], ['image/jpeg', jpeg]]) {
        if (unsupported.has(type)) continue;
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
        if (blob?.type === type) return blob;
        if (blob) unsupported.add(type);
    }
    throw new Error('Ce navigateur ne peut pas convertir cette image.');
}

async function drawAtHeight(blob, height) {
    const url = URL.createObjectURL(blob);
    try {
        const image = new Image();
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new Error('Image illisible.'));
            image.src = url;
        });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(image.width * (height / image.height));
        canvas.height = height;
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, height);
        return { canvas, width: image.width, height: image.height };
    } finally {
        URL.revokeObjectURL(url);
    }
}

export async function encodeTomePage(blob) {
    const { canvas } = await drawAtHeight(blob, PAGE_HEIGHT);
    return encodeCanvas(canvas, { avif: 0.82, webp: 0.85 });
}

export function releaseThumbnails(pages) {
    for (const { thumbUrl } of pages) URL.revokeObjectURL(thumbUrl);
}

/** Reads a CBZ/ZIP. The caller owns the returned thumbnails and must release them. */
export async function readTomeArchive(file, { onProgress = () => {}, signal } = {}) {
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(file);
    const entries = Object.values(zip.files)
        .filter((entry) => !entry.dir && IMAGE_FILE.test(entry.name) && !entry.name.includes('__MACOSX'))
        .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));
    if (!entries.length) throw new Error('Cette archive ne contient aucune image.');

    const pages = [];
    try {
        for (const [index, entry] of entries.entries()) {
            signal?.throwIfAborted();
            const blob = await entry.async('blob');
            const { canvas, width, height } = await drawAtHeight(blob, THUMBNAIL_HEIGHT);
            const thumbnail = await encodeCanvas(canvas, { avif: 0.35, webp: 0.35, jpeg: 0.5 });
            pages.push({
                id: crypto.randomUUID(), index, filename: entry.name.split('/').pop(),
                thumbUrl: URL.createObjectURL(thumbnail), width, height, blob, chapterId: null,
            });
            onProgress(Math.round((pages.length / entries.length) * 100));
        }
        return markDoublePageSpreads(pages);
    } catch (error) {
        releaseThumbnails(pages);
        throw error;
    }
}
