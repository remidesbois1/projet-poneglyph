const rateLimit = require('express-rate-limit');
const { createAdminRateLimitSkip } = require('./auth');

const DEFAULT_SEARCHES_PER_MINUTE = 30;
const DEFAULT_DAILY_CALLS = 2_000;

function readLimit(name, fallback) {
  const value = process.env[name]?.trim();
  return value && /^\d+$/.test(value) ? Number(value) : fallback;
}

// Runs after query validation: only the paid mode is counted.
function createSemanticSearchLimiter({
  limit = readLimit('SEMANTIC_SEARCH_PER_MINUTE', DEFAULT_SEARCHES_PER_MINUTE),
  skipAdmin = createAdminRateLimitSkip(),
} = {}) {
  return rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skip: async (req) => req.validated?.query?.mode !== 'semantic' || skipAdmin(req),
    message: {
      code: 'SEMANTIC_RATE_LIMITED',
      error: 'Trop de recherches sémantiques en peu de temps. Réessayez dans une minute.',
    },
  });
}

// Global daily ceiling of paid calls per provider, reset at midnight UTC and on restart.
function createProviderBudget({
  limits = {
    voyage: readLimit('SEMANTIC_DAILY_CAP_VOYAGE', DEFAULT_DAILY_CALLS),
    gemini: readLimit('SEMANTIC_DAILY_CAP_GEMINI', DEFAULT_DAILY_CALLS),
  },
  now = Date.now,
} = {}) {
  let day = null;
  let used = {};
  return {
    tryConsume(provider) {
      const today = Math.floor(now() / 86_400_000);
      if (today !== day) {
        day = today;
        used = {};
      }
      const count = used[provider] || 0;
      if (count >= limits[provider]) return false;
      used[provider] = count + 1;
      return true;
    },
  };
}

module.exports = { createProviderBudget, createSemanticSearchLimiter };
