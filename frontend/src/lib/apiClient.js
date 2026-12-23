import axios from 'axios';
import { getSupabaseSession, refreshSupabaseSession } from './supabaseSession';

// Top-level routes of the site: anything else in first position is a manga slug.
const NON_MANGA_ROUTES = new Set([
    'login', 'reinitialiser-mot-de-passe', 'mon-compte', 'mentions-legales', 'confidentialite', 'sandbox',
    'api', '_next', 'favicon.ico', 'manifest.json',
]);

const apiClient = axios.create({
    baseURL: process.env.NEXT_PUBLIC_BACKEND_URL,
});

apiClient.interceptors.request.use(async (config) => {
    const session = await getSupabaseSession({ expectedUserId: config._supabaseUserId });
    const token = session?.access_token;
    if (typeof window !== 'undefined') {

        const pathSegments = window.location.pathname.split('/');
        const possibleSlug = pathSegments[1];

        if (possibleSlug && !NON_MANGA_ROUTES.has(possibleSlug)) {
            // An explicit manga always wins over the one read from the address bar.
            config.params = { ...config.params, manga: config.params?.manga ?? possibleSlug };
        }
    }

    if (token) {
        config.headers = config.headers || {};
        config.headers.Authorization = `Bearer ${token}`;
        config._supabaseUserId = session.user.id;
    }

    return config;
});

apiClient.interceptors.response.use(response => response, async (error) => {
    const config = error.config;
    const status = error.response?.status;
    const code = error.response?.data?.code;
    const authorization = config?.headers?.get?.('Authorization') || config?.headers?.Authorization;
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    const authRejected = status === 401 && (!code || code === 'SUPABASE_AUTH_REQUIRED');
    const authUnavailable = status === 503 && code === 'SUPABASE_UNAVAILABLE';
    // These failures happen in authentication middleware, before any page work.
    // Never retry embeddings, a denied admin role, or an ambiguous network failure.
    if (!config || config._supabaseRetried || config.signal?.aborted || !token
        || (!authRejected && !authUnavailable)) throw error;
    config._supabaseRetried = true;
    if (authRejected) {
        await refreshSupabaseSession(token, { expectedUserId: config._supabaseUserId });
    }
    if (config.signal?.aborted) throw error;
    return apiClient.request(config);
});

export default apiClient;
