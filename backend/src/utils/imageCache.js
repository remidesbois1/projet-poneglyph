const LRUCache = require('lru-cache');
const crypto = require('crypto');

const MAX_CACHE_SIZE_BYTES = 100 * 1024 * 1024;
// Bounds the full-size images held in memory at once: libvips already uses every core for each one.
const MAX_CONCURRENT_IMAGE_JOBS = 4;

const imageCache = new LRUCache({
    max: MAX_CACHE_SIZE_BYTES,
    length: (value) => (Buffer.isBuffer(value) ? value.length : 1024),
});

const cacheKey = {
    cover: ({ path, width }) => `cover:${path}:${width}`,
    pagePreview: ({ pageId, revision }) => `page-preview:${pageId}:${revision}`,
    pageThumbnail: ({ pageId, revision, width }) => `page-thumbnail:${pageId}:${revision}:${width}`,
    pageMiniature: ({ pageId, source }) => `page-miniature:v1:${pageId}:${crypto.createHash('sha256').update(source).digest('hex')}`,
};

function getPageRevision(bubbles) {
    if (!bubbles || bubbles.length === 0) return '0';
    return crypto.createHash('md5').update(JSON.stringify(bubbles)).digest('hex').substring(0, 8);
}

function createJobQueue(maxConcurrent) {
    const waiting = [];
    let running = 0;
    return async function run(job) {
        if (running >= maxConcurrent) await new Promise((resolve) => waiting.push(resolve));
        else running += 1;
        try {
            return await job();
        } finally {
            // A waiting job takes over the slot directly, so the count never exceeds the maximum.
            if (waiting.length) waiting.shift()();
            else running -= 1;
        }
    };
}

const runImageJob = createJobQueue(MAX_CONCURRENT_IMAGE_JOBS);
const pendingImages = new Map();

// Identical requests share one computation. Never call it from inside a running image job:
// nested jobs could wait for each other's slot.
function getOrCreateImage(key, create) {
    const cached = imageCache.get(key);
    if (cached) return Promise.resolve(cached);
    let pending = pendingImages.get(key);
    if (!pending) {
        pending = create()
            .then((buffer) => {
                imageCache.set(key, buffer);
                return buffer;
            })
            .finally(() => pendingImages.delete(key));
        pendingImages.set(key, pending);
    }
    return pending;
}

module.exports = {
    imageCache,
    cacheKey,
    createJobQueue,
    getOrCreateImage,
    getPageRevision,
    runImageJob
};
