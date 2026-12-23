const { setTimeout: sleep } = require('node:timers/promises');
const { supabaseAdmin } = require('../config/supabaseClient');
const { EMBEDDING_PROVIDERS, generatePageVector, savePageVectors } = require('../services/pageEmbeddings');
const { iterateById } = require('../utils/keysetPagination');
const { logger } = require('../utils/logger');
const { buildPageEmbeddingText } = require('../utils/pageEmbeddingText');

const MAX_CONSECUTIVE_FAILURES = 5;
const RETRY_DELAYS_MS = [5_000, 20_000];
const PAGE_COLUMNS = 'id, description, url_image, description_model, description_prompt_version, description_generated_at, bulles(texte_propose, statut, order)';

function selectPages(db, columns, { mangaSlug, where, options }) {
  const query = db.from('pages').select(
    mangaSlug ? `${columns}, chapitres!inner(tomes!inner(mangas!inner(slug)))` : columns,
    options
  );
  return where(mangaSlug ? query.eq('chapitres.tomes.mangas.slug', mangaSlug) : query);
}

async function countPages(db, { mangaSlug, where }) {
  const { count, error } = await selectPages(db, 'id', { mangaSlug, where, options: { count: 'exact', head: true } });
  if (error) throw error;
  return count || 0;
}

function isTransient(error) {
  const status = error?.response?.status;
  return status === 429 || status >= 500 || ['ECONNABORTED', 'ECONNRESET', 'ETIMEDOUT'].includes(error?.code);
}

async function generateWithRetry(provider, text, imageRef, { signal, retryDelays }) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await generatePageVector(provider, text, imageRef, { signal });
    } catch (error) {
      if (attempt >= retryDelays.length || !isTransient(error)) throw error;
      await sleep(retryDelays[attempt], undefined, { signal });
    }
  }
}

// The provenance trigger drops the Astra marker when a vector changes and description_generated_at
// does not. The description is the same one here, so move the timestamp by one millisecond.
function keepProvenance(page) {
  if (!page.description_generated_at) return {};
  return {
    description_model: page.description_model,
    description_prompt_version: page.description_prompt_version,
    description_generated_at: new Date(Date.parse(page.description_generated_at) + 1).toISOString(),
  };
}

// Embeds every page matching `where`, in increasing id order. The same filter guards the write, so a page
// updated by someone else in the meantime is left alone, and a new run continues where this one stopped.
async function embedPages({
  db = supabaseAdmin,
  providers,
  where,
  mangaSlug = null,
  limit = Infinity,
  batchSize = 10,
  delayMs = 0,
  retryDelays = RETRY_DELAYS_MS,
  signal,
  onProgress = () => {},
}) {
  const counts = { processed: 0, skipped: 0, failed: 0 };
  let consecutiveFailures = 0;

  for await (const page of iterateById(() => selectPages(db, PAGE_COLUMNS, { mangaSlug, where }), { batchSize })) {
    if (signal?.aborted || counts.processed + counts.failed >= limit) break;
    const text = buildPageEmbeddingText(page);
    if (!text) {
      counts.skipped += 1;
      onProgress(counts);
      continue;
    }
    try {
      const vectors = {};
      for (const provider of providers) {
        vectors[EMBEDDING_PROVIDERS[provider].column] = await generateWithRetry(provider, text, page.url_image, { signal, retryDelays });
      }
      const saved = await savePageVectors(db, page.id, vectors, { where, provenance: keepProvenance(page) });
      counts[saved ? 'processed' : 'skipped'] += 1;
      consecutiveFailures = 0;
    } catch (error) {
      if (signal?.aborted) break;
      counts.failed += 1;
      consecutiveFailures += 1;
      logger.error('page_embedding_failed', {
        page_id: page.id,
        providers,
        error_code: error?.response?.status || error?.code || error?.name,
      });
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        const stopError = new Error(`Arrêt après ${MAX_CONSECUTIVE_FAILURES} échecs consécutifs : fournisseur indisponible, quota atteint ou écriture refusée.`);
        stopError.code = 'TOO_MANY_FAILURES';
        onProgress(counts);
        throw stopError;
      }
    }
    onProgress(counts);
    if (delayMs > 0) await sleep(delayMs, undefined, { signal }).catch(() => {});
  }
  return counts;
}

// One backfill per provider for the whole process: a second click cannot pay for the same pages twice.
// State is in memory. A restart loses the progress display only, since a new run selects the missing vectors.
function createBackfillManager({ db = supabaseAdmin, embed = embedPages, count = countPages } = {}) {
  const runs = new Map();

  function describe(provider) {
    const { controller: _controller, done: _done, ...state } = runs.get(provider) || {
      status: 'idle', manga: null, processed: 0, total: null, skipped: 0, failed: 0, startedAt: null, finishedAt: null, error: null,
    };
    return { provider, ...state };
  }

  const isActive = (provider) => ['running', 'stopping'].includes(runs.get(provider)?.status);

  function start(provider, mangaSlug = null) {
    if (isActive(provider)) return false;
    const { column, delayMs } = EMBEDDING_PROVIDERS[provider];
    const where = (query) => query.is(column, null);
    const run = {
      status: 'running', manga: mangaSlug, processed: 0, total: null, skipped: 0, failed: 0,
      startedAt: new Date().toISOString(), finishedAt: null, error: null, controller: new AbortController(),
    };
    runs.set(provider, run);
    logger.info('embedding_backfill_started', { provider, manga: mangaSlug });

    run.done = (async () => {
      try {
        run.total = await count(db, { mangaSlug, where });
        await embed({
          db, providers: [provider], where, mangaSlug, delayMs, signal: run.controller.signal,
          onProgress: (counts) => Object.assign(run, counts),
        });
        run.status = run.controller.signal.aborted ? 'stopped' : 'completed';
      } catch (error) {
        run.status = 'failed';
        run.error = error.code === 'TOO_MANY_FAILURES' ? error.message : 'La lecture des pages a échoué.';
        logger.error('embedding_backfill_failed', { provider, error_code: error?.code || error?.name });
      }
      run.finishedAt = new Date().toISOString();
      logger.info('embedding_backfill_finished', describe(provider));
    })();
    return true;
  }

  function stop(provider) {
    if (!isActive(provider)) return false;
    const run = runs.get(provider);
    run.status = 'stopping';
    run.controller.abort();
    return true;
  }

  return {
    describe,
    list: () => Object.keys(EMBEDDING_PROVIDERS).map(describe),
    start,
    stop,
    async stopAll() {
      for (const provider of runs.keys()) stop(provider);
      await Promise.all([...runs.values()].map((run) => run.done));
    },
  };
}

const embeddingBackfills = createBackfillManager();

module.exports = { countPages, createBackfillManager, embedPages, embeddingBackfills, selectPages };
