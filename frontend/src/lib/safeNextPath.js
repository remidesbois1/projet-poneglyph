// @ts-check
const PLACEHOLDER_ORIGIN = 'https://internal.invalid';

// router.push() executes `javascript:` URLs and follows foreign origins,
// so only the path of a same-origin URL is ever returned.
export function getSafeNextPath(next, fallback = '/') {
    if (!next || !next.startsWith('/')) return fallback;
    try {
        const url = new URL(next, PLACEHOLDER_ORIGIN);
        if (url.origin !== PLACEHOLDER_ORIGIN || url.pathname.startsWith('//')) return fallback;
        return `${url.pathname}${url.search}${url.hash}`;
    } catch {
        return fallback;
    }
}
