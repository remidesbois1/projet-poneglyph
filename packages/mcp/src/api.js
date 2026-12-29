const TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 4;
const MAX_RETRY_DELAY_MS = 20_000;
const RETRIED_STATUSES = new Set([429, 502, 503, 504]);

export class ApiError extends Error {
  constructor(status, body, request) {
    const details = body?.details?.map(({ path, message }) => `${path}: ${message}`).join('; ');
    super([body?.error || `HTTP ${status}`, details].filter(Boolean).join(' '));
    this.name = 'ApiError';
    this.status = status;
    this.code = body?.code ?? null;
    this.request = request;
  }
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function retryDelay(response, attempt) {
  const seconds = Number(response?.headers.get('retry-after'));
  const delay = seconds > 0 ? seconds * 1000 : 500 * 2 ** attempt;
  return Math.min(delay, MAX_RETRY_DELAY_MS);
}

/**
 * Client of the Poneglyph API. Without `session` every call is anonymous.
 * Only reads are repeated after a failure: a write that got no answer may have been applied.
 */
export function createApi({ apiUrl, session = null, fetchImpl = fetch, wait = pause }) {
  async function send(method, path, { query, body, form, token }) {
    const url = new URL(`${apiUrl}${path}`);
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
    }
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetchImpl(url, {
      method,
      headers,
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
      signal: form ? undefined : AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  async function request(method, path, options = {}) {
    const isRead = method === 'GET';
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      const token = session ? await session.token() : null;
      const isLast = attempt >= MAX_ATTEMPTS - 1;
      let response;
      try {
        response = await send(method, path, { ...options, token });
      } catch (error) {
        if (!isRead || isLast) {
          throw new Error(isRead
            ? `The Poneglyph API is unreachable (${error.message}).`
            : `No answer from the Poneglyph API (${error.message}). The change may have been applied: read the page again before retrying.`, { cause: error });
        }
        await wait(retryDelay(null, attempt));
        continue;
      }
      if (response.ok) {
        if (response.status === 204) return null;
        return options.as === 'buffer' ? Buffer.from(await response.arrayBuffer()) : response.json();
      }
      const error = new ApiError(response.status, await response.json().catch(() => null), `${method} ${path}`);
      // Both answers come from the authentication step, before any work on the page.
      if (error.status === 401 && session && !refreshed) {
        refreshed = true;
        await session.refresh(token);
        continue;
      }
      const isSafeToRepeat = isRead || error.code === 'SUPABASE_UNAVAILABLE' || error.status === 429;
      if (!RETRIED_STATUSES.has(error.status) || !isSafeToRepeat || isLast) throw error;
      await wait(retryDelay(response, attempt));
    }
  }

  return {
    get: (path, options) => request('GET', path, options),
    post: (path, body, options) => request('POST', path, { ...options, body }),
    put: (path, body = {}) => request('PUT', path, { body }),
    delete: (path) => request('DELETE', path),
    upload: (path, form) => request('POST', path, { form }),
  };
}

// The miniature and the originals are the only unblurred renditions: they are not in this list.
const PUBLIC_ROUTES = [
  /^\/api\/mangas$/,
  /^\/api\/tomes$/,
  /^\/api\/chapitres\/tome\/\d+$/,
  /^\/api\/pages$/,
  /^\/api\/pages\/\d+\/(?:bulles|image)$/,
  /^\/api\/search$/,
  /^\/api\/analyse\/metadata-suggestions$/,
  /^\/v2\/series\/[a-z0-9-]+\/chapters\/\d+\/pages\/\d+$/,
];

/** Anonymous, read-only and limited to the routes above, whatever a tool asks for. */
export function createPublicApi(options) {
  const api = createApi({ ...options, session: null });
  return {
    async get(path, request) {
      if (!PUBLIC_ROUTES.some((route) => route.test(path))) throw new Error(`Route not available to the public server: ${path}`);
      return api.get(path, request);
    },
  };
}
