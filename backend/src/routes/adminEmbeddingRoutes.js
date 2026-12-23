const express = require('express');
const { supabaseAdmin } = require('../config/supabaseClient');
const { embeddingBackfills } = require('../jobs/embeddingBackfill');
const { EMBEDDING_PROVIDERS } = require('../services/pageEmbeddings');
const { SemanticRebuildError } = require('../services/pageSemanticRebuild');
const { generateGeminiEmbedding } = require('../utils/geminiClient');
const { getPageImagePath } = require('../utils/publicMedia');
const { generateVoyageEmbedding } = require('../utils/voyageClient');
const { backfillParamsSchema } = require('../validation/adminSchemas');
const { mangaQuerySchema, validateRequest } = require('../validation/requestSchemas');
const { adminOnly, adminRoute } = require('./adminRouteHelpers');
const { createPageSemanticRebuildHandler, ensureSemanticRebuildAvailable, readUserGeminiApiKey } = require('./pageSemanticRebuildRoutes');

const router = express.Router();
const EMBEDDING_STATS_PAGE_SIZE = 1000;

async function getAllAiEmbeddingStats(mangaSlug) {
  const rows = [];
  for (;;) {
    const { data, error } = await supabaseAdmin
      .rpc('get_ai_embedding_stats', { p_manga_slug: mangaSlug || null })
      .range(rows.length, rows.length + EMBEDDING_STATS_PAGE_SIZE - 1);
    if (error) throw error;
    if (!data?.length) return rows;
    rows.push(...data);
  }
}

router.get('/ai-models/embedding-stats', adminOnly, validateRequest({ query: mangaQuerySchema }), adminRoute('admin_embedding_stats_failed', 'Erreur lors de la récupération des statistiques d’embeddings.', async (req, res) => {
  const pages = await getAllAiEmbeddingStats(req.validated.query.manga);
  res.json(pages.map((page) => ({ ...page, url_image: getPageImagePath(page.id) })));
}));

router.get('/ai-models/semantic-rebuild-status', adminOnly, async (req, res) => {
  try {
    ensureSemanticRebuildAvailable(readUserGeminiApiKey(req));
    const { error } = await supabaseAdmin.from('pages')
      .select('description_model, description_prompt_version, description_generated_at').limit(1);
    if (error) throw error;
    res.json({ ready: true });
  } catch (error) {
    const isExpected = error instanceof SemanticRebuildError;
    res.status(isExpected ? error.statusCode : 503).json({
      code: isExpected ? error.code : 'SEMANTIC_REBUILD_UNAVAILABLE',
      error: isExpected ? error.message : 'Appliquez la migration SQL du rebuild Astra avant de lancer le traitement.',
    });
  }
});

router.post('/ai-models/rebuild-page-semantic-data', adminOnly, createPageSemanticRebuildHandler({
  db: supabaseAdmin,
  generateVoyageEmbedding,
  generateGeminiEmbedding,
  ensureAvailable: ensureSemanticRebuildAvailable,
}));

function startBackfill(provider) {
  const { label, isAvailable } = EMBEDDING_PROVIDERS[provider];
  return adminRoute('admin_backfill_start_failed', `Erreur lors du démarrage du backfill ${label}.`, async (req, res) => {
    if (!isAvailable()) {
      res.status(503).json({ code: 'BACKFILL_UNAVAILABLE', error: `${label} n’est pas configuré sur ce serveur.` });
      return;
    }
    // The interface sends the manga in the body, the API client adds it to the query.
    const manga = mangaQuerySchema.safeParse({ manga: req.query.manga ?? req.body?.manga });
    if (!manga.success) {
      res.status(400).json({ error: 'Manga invalide.' });
      return;
    }
    if (!embeddingBackfills.start(provider, manga.data.manga)) {
      res.status(409).json({
        code: 'BACKFILL_RUNNING',
        error: `Un backfill ${label} est déjà en cours.`,
        backfill: embeddingBackfills.describe(provider),
      });
      return;
    }
    res.status(202).json({ message: `Backfill ${label} démarré en tâche de fond.`, backfill: embeddingBackfills.describe(provider) });
  });
}

router.post('/ai-models/trigger-backfill', adminOnly, startBackfill('gemini'));
router.post('/ai-models/trigger-backfill-voyage', adminOnly, startBackfill('voyage'));
router.post('/ai-models/trigger-backfill-f2llm', adminOnly, startBackfill('f2llm'));

router.get('/ai-models/backfills', adminOnly, (_req, res) => {
  res.json({ backfills: embeddingBackfills.list() });
});

router.post('/ai-models/backfills/:provider/stop', adminOnly, validateRequest({ params: backfillParamsSchema }), (req, res) => {
  const { provider } = req.validated.params;
  if (!embeddingBackfills.stop(provider)) {
    return res.status(409).json({ code: 'BACKFILL_NOT_RUNNING', error: 'Aucun backfill en cours pour ce fournisseur.' });
  }
  return res.status(202).json(embeddingBackfills.describe(provider));
});

module.exports = router;
