const cors = require('cors');
const express = require('express');

const { createLoginClient } = require('./config/supabaseClient');
const { configureClientIp } = require('./config/trustedProxy');
const { forwardAsyncErrors } = require('./middleware/asyncErrors');
const { authMiddleware, roleCheck } = require('./middleware/auth');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const { publicApiAccessMiddleware } = require('./middleware/publicApiAccess');
const { createRateLimiters } = require('./middleware/rateLimits');
const { requestLogger } = require('./middleware/requestLogger');
const { createSecurityHeaders } = require('./middleware/securityHeaders');
const { publicApiSpec } = require('./openapi/publicApi');
const accountRoutes = require('./routes/accountRoutes');
const adminRoutes = require('./routes/adminRoutes');
const analysisRoutes = require('./routes/analysisRoutes');
const bulleRoutes = require('./routes/bulleRoutes');
const chapitreRoutes = require('./routes/chapitreRoutes');
const coverRoutes = require('./routes/coverRoutes');
const { createHealthRouter } = require('./routes/healthRoutes');
const mangaRoutes = require('./routes/mangaRoutes');
const moderationRoutes = require('./routes/moderationRoutes');
const { createOcrBatchRouter } = require('./routes/ocrBatchRoutes');
const pageRoutes = require('./routes/pageRoutes');
const searchRoutes = require('./routes/searchRoutes');
const statsRoutes = require('./routes/statsRoutes');
const tomeRoutes = require('./routes/tomeRoutes');
const userRoutes = require('./routes/userRoutes');
const publicV1Routes = require('./routes/v1/publicRoutes');
const publicV2Routes = require('./routes/v2/publicRoutes');

const SITE_ORIGINS = [
  'https://onepiece-index.com',
  'https://www.onepiece-index.com',
  'https://poneglyph.fr',
  'https://www.poneglyph.fr',
];
const DEVELOPMENT_ORIGINS = ['http://localhost:5173', 'http://localhost:3000'];

async function login(req, res) {
  const { email, password } = req.body;
  if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
    return res.status(400).json({ error: 'Email et mot de passe requis.' });
  }
  const { data, error } = await createLoginClient().auth.signInWithPassword({ email, password });
  if (!error) return res.json({ session: data.session });
  if (!error.status || error.status === 429 || error.status >= 500) {
    return res.status(503).json({ code: 'SUPABASE_UNAVAILABLE', error: 'La connexion est temporairement indisponible. Réessayez dans un instant.' });
  }
  if (error.code === 'email_not_confirmed') {
    return res.status(401).json({ code: 'EMAIL_NOT_CONFIRMED', error: 'Confirmez votre adresse e-mail avant de vous connecter.' });
  }
  return res.status(401).json({ code: 'INVALID_CREDENTIALS', error: 'E-mail ou mot de passe incorrect.' });
}

/** Builds the whole API without listening or starting background work. */
function createApp({ env, limits, healthChecks } = {}) {
  forwardAsyncErrors();
  const app = express();
  app.disable('x-powered-by');
  configureClientIp(app, env.trustedProxies);

  const { globalLimiter, statsLimiter, publicLimiter, loginLimiter } = createRateLimiters({ limits });

  app.use(createSecurityHeaders({ https: env.isProduction }));
  // Before the log and the limiters: the container probes itself every 30 s.
  app.use(createHealthRouter({ commit: env.commit, checks: healthChecks }));
  app.use(requestLogger);
  app.use(cors({
    origin: [...SITE_ORIGINS, ...(env.isProduction ? [] : DEVELOPMENT_ORIGINS), ...env.allowedOrigins],
    credentials: true,
    exposedHeaders: ['Content-Disposition', 'Retry-After', 'X-Request-ID'],
  }));
  app.use(publicApiAccessMiddleware);
  app.use(globalLimiter);
  // Describes every page of a volume: larger than the general limit, so only an Admin may send it.
  app.use('/api/admin/tomes/batch-pages', authMiddleware, roleCheck(['Admin']), express.json({ limit: '10mb' }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/', (req, res) => {
    res.json({ message: 'API Projet Poneglyph fonctionnelle.', timestamp: new Date().toISOString() });
  });
  app.post('/api/login', loginLimiter, login);

  app.use('/api/tomes', tomeRoutes);
  app.use('/api/chapitres', chapitreRoutes);
  app.use('/api/pages', pageRoutes);
  app.use('/api/bulles', bulleRoutes);
  app.use('/api/search', searchRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/ocr-batches', createOcrBatchRouter());
  app.use('/api/moderation', moderationRoutes);
  app.use('/api/analyse', analysisRoutes);
  app.use('/api/user', userRoutes);
  app.use('/api/account', accountRoutes);
  app.use('/api/stats', statsLimiter, statsRoutes);
  app.use('/api/mangas', mangaRoutes);
  app.use('/api/covers', coverRoutes);

  app.get('/openapi.json', publicLimiter, (req, res) => {
    res.set('Cache-Control', 'public, max-age=300').json(publicApiSpec);
  });
  app.use('/v1', publicLimiter, publicV1Routes);
  app.use('/v2', publicLimiter, publicV2Routes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
