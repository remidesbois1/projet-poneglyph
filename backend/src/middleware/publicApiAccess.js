const { supabaseAdmin } = require('../config/supabaseClient');

const CACHE_TTL_MS = 60_000;
const FAILURE_RETRY_MS = 5_000;
// Every request goes through this check: a stalled database must not hold the whole API.
const REFRESH_TIMEOUT_MS = 3_000;

function normalizeIp(ip) {
  return ip ? String(ip).trim().replace(/^::ffff:/i, '') : null;
}

// Express resolves req.ip from the trusted proxies only. Raw headers can be forged by the client.
function getClientIp(req) {
  return normalizeIp(req.ip);
}

function createPublicApiAccessMiddleware({
  client = supabaseAdmin,
  cacheTtlMs = CACHE_TTL_MS,
  now = () => Date.now(),
} = {}) {
  let bannedIps = new Set();
  let refreshAfter = 0;
  let refreshPromise = null;

  function refresh() {
    refreshPromise ||= (async () => {
      try {
        const { data, error } = await client
          .from('banned_ips')
          .select('ip')
          .abortSignal(AbortSignal.timeout(REFRESH_TIMEOUT_MS));
        if (error) throw error;
        bannedIps = new Set(data.map((row) => normalizeIp(row.ip)));
        refreshAfter = now() + cacheTtlMs;
      } catch (error) {
        refreshAfter = now() + FAILURE_RETRY_MS;
        console.error('[Access rules] Unable to refresh the banned addresses:', error);
      } finally {
        refreshPromise = null;
      }
    })();
    return refreshPromise;
  }

  return async function publicApiAccess(req, res, next) {
    const ip = getClientIp(req);
    if (now() >= refreshAfter) await refresh();
    if (ip && bannedIps.has(ip)) return res.status(403).json({ error: 'Access denied.' });
    req.clientIp = ip;
    return next();
  };
}

const publicApiAccessMiddleware = createPublicApiAccessMiddleware();

module.exports = {
  createPublicApiAccessMiddleware,
  getClientIp,
  publicApiAccessMiddleware,
};
