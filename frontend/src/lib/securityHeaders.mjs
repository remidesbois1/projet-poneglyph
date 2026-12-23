/** Origin of an environment URL, or null when it is missing or malformed. */
function originOf(url) {
    try {
        return new URL(url).origin;
    } catch {
        return null;
    }
}

/**
 * Every origin the site talks to. `script-src` keeps 'unsafe-inline': Next.js writes its data in inline scripts and a
 * nonce would force every page to be rendered on demand. The policy therefore relies on closed lists of destinations:
 * an injected script can neither load another one nor send the session or an API key to an unknown host.
 */
export function buildContentSecurityPolicy({ backendUrl, supabaseUrl, isDevelopment = false }) {
    const backend = originOf(backendUrl);
    const supabase = originOf(supabaseUrl);
    const directives = {
        'default-src': ["'self'"],
        'script-src': [
            "'self'",
            "'unsafe-inline'",
            // ONNX Runtime compiles its WebAssembly module in the workers.
            "'wasm-unsafe-eval'",
            isDevelopment && "'unsafe-eval'",
        ],
        'worker-src': ["'self'", 'blob:'],
        'style-src': ["'self'", "'unsafe-inline'"],
        'font-src': ["'self'"],
        'img-src': ["'self'", 'blob:', 'data:', backend, 'https://s3.onepiece-index.com'],
        'connect-src': [
            "'self'",
            'blob:',
            'data:',
            backend,
            supabase,
            supabase?.replace(/^http/, 'ws'),
            // Gemini, called from the browser with the user's own key.
            'https://generativelanguage.googleapis.com',
            // Model files: huggingface.co redirects to its storage hosts.
            'https://huggingface.co',
            'https://*.huggingface.co',
            'https://*.hf.co',
            // Commands of the desktop application.
            'ipc:',
            'http://ipc.localhost',
            isDevelopment && 'ws:',
        ],
        'frame-src': ["'none'"],
        // The desktop application opens the site as its main page, never in a frame.
        'frame-ancestors': ["'none'"],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
    };

    return Object.entries(directives)
        .map(([name, sources]) => `${name} ${sources.filter(Boolean).join(' ')}`)
        .join('; ');
}

export function buildSecurityHeaders(environment) {
    return [
        { key: 'Content-Security-Policy', value: buildContentSecurityPolicy(environment) },
        // Both are required for SharedArrayBuffer, hence for multi-threaded WebAssembly.
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()' },
    ];
}
