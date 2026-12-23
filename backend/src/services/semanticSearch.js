const LRUCache = require('lru-cache');
const { getPageImagePath } = require('../utils/publicMedia');
const { isMissingFunction } = require('../utils/supabaseQueries');
const { raceAbort } = require('../utils/requestAbort');
const { logger } = require('../utils/logger');

const MATCH_RPCS = {
  voyage: { filtered: 'match_pages_filtered', legacy: 'match_pages' },
  gemini: { filtered: 'match_pages_gemini_filtered', legacy: 'match_pages_gemini' },
  f2llm: { filtered: 'match_pages_f2llm_filtered', legacy: 'match_pages_f2llm' },
};
const MATCH_THRESHOLD = 0.30;
const MATCH_COUNT = 100;
const LEGACY_MATCH_COUNT = 400;
const FILTERED_RPC_RETRY_MS = 5 * 60_000;
const DUAL_OVERLAP_BONUS = 1.15;
const RERANK_WINDOW = 24;
const RERANK_MIN_SCORE = 70;
const PAID_RESULTS_CACHE_SIZE = 1_000;
const PAID_RESULTS_TTL_MS = 6 * 60 * 60_000;

class SemanticSearchUnavailableError extends Error {
  constructor() {
    super('No semantic search provider is available.');
    this.name = 'SemanticSearchUnavailableError';
    this.code = 'SEMANTIC_SEARCH_UNAVAILABLE';
    this.statusCode = 503;
  }
}

function normalizeQuery(query) {
  return query.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function parseDescription(description) {
  if (typeof description !== 'string') return description;
  try {
    return JSON.parse(description);
  } catch {
    return null;
  }
}

function matchesMetadata(page, { characters, arc }) {
  if (!characters?.length && !arc) return true;
  const metadata = parseDescription(page.description)?.metadata;
  if (!metadata) return false;
  const includes = (value, search) => String(value).toLowerCase().includes(search.toLowerCase());
  if (characters?.length) {
    const present = Array.isArray(metadata.characters) ? metadata.characters : [];
    if (!characters.some((name) => present.some((value) => includes(value, name)))) return false;
  }
  return !arc || includes(metadata.arc || '', arc);
}

function toResult(page, scores, similarity = page.similarity) {
  return {
    type: 'semantic',
    id: `page-${page.id}`,
    page_id: page.id,
    url_image: getPageImagePath(page.id),
    content: parseDescription(page.description)?.content || '',
    context: `Tome ${page.tome_numero} - Chap. ${page.chapitre_numero} - Page ${page.numero_page}`,
    scores,
    similarity,
  };
}

function toRerankDocument(page) {
  const description = parseDescription(page.description);
  const characters = description?.metadata?.characters;
  return `${description?.content || ''} (Persos: ${Array.isArray(characters) ? characters.join(', ') : ''})`;
}

function mergeMatches(matchesByProvider) {
  const pages = new Map();
  for (const matches of matchesByProvider) {
    for (const page of matches) {
      const known = pages.get(page.id);
      if (known) {
        known.similarity = Math.min(Math.max(known.similarity, page.similarity) * DUAL_OVERLAP_BONUS, 1);
      } else {
        pages.set(page.id, { ...page });
      }
    }
  }
  return Array.from(pages.values()).sort((left, right) => right.similarity - left.similarity || left.id - right.id);
}

function createSemanticSearch({
  client,
  embedders,
  rerank: rerankDocuments,
  budget,
  now = Date.now,
}) {
  const paidResults = new LRUCache({ max: PAID_RESULTS_CACHE_SIZE, maxAge: PAID_RESULTS_TTL_MS });
  const pendingCalls = new Map();
  const filteredRpcRetryAt = {};

  // Identical paid calls are cached, and shared while in flight. A call already sent is billed
  // anyway, so it completes and fills the cache even when its client leaves.
  function callProvider(provider, key, call) {
    const cached = paidResults.get(key);
    if (cached) return Promise.resolve(cached);
    let pending = pendingCalls.get(key);
    if (!pending) {
      if (!budget.tryConsume(provider)) {
        return Promise.reject(Object.assign(new Error('Daily provider cap reached.'), { code: 'PROVIDER_DAILY_CAP' }));
      }
      pending = call()
        .then((result) => {
          paidResults.set(key, result);
          return result;
        })
        .finally(() => pendingCalls.delete(key));
      pendingCalls.set(key, pending);
    }
    return pending;
  }

  async function matchPages(provider, embedding, { filters, includeHidden, signal }) {
    const { filtered, legacy } = MATCH_RPCS[provider];
    if (now() >= (filteredRpcRetryAt[provider] || 0)) {
      const { data, error } = await client.rpc(filtered, {
        query_embedding: embedding,
        match_threshold: MATCH_THRESHOLD,
        match_count: MATCH_COUNT,
        p_manga_slug: filters.manga || null,
        p_tome_numero: filters.tome || null,
        p_characters: filters.characters?.length ? filters.characters : null,
        p_arc: filters.arc || null,
        p_enabled_only: !includeHidden,
      }).abortSignal(signal);
      if (!error) return data || [];
      if (!isMissingFunction(error)) throw error;
      filteredRpcRetryAt[provider] = now() + FILTERED_RPC_RETRY_MS;
    }

    // Removable once 2026-12-23_03_indexes_and_search.sql is applied.
    const [matches, visible] = await Promise.all([
      client.rpc(legacy, {
        query_embedding: embedding,
        match_threshold: MATCH_THRESHOLD,
        match_count: LEGACY_MATCH_COUNT,
      }).abortSignal(signal),
      includeHidden ? null : client.from('mangas').select('slug').eq('enabled', true).abortSignal(signal),
    ]);
    if (matches.error) throw matches.error;
    if (visible?.error) throw visible.error;
    const visibleSlugs = visible && new Set(visible.data.map((manga) => manga.slug));
    return (matches.data || []).filter((page) => (
      (!visibleSlugs || visibleSlugs.has(page.manga_slug))
      && (!filters.manga || page.manga_slug === filters.manga)
      && (!filters.tome || page.tome_numero === filters.tome)
      && matchesMetadata(page, filters)
    )).slice(0, MATCH_COUNT);
  }

  async function searchProvider(provider, query, options) {
    try {
      const embedding = await raceAbort(
        callProvider(provider, `${provider}:${normalizeQuery(query)}`, () => embedders[provider](query)),
        options.signal
      );
      return await matchPages(provider, embedding, options);
    } catch (error) {
      if (!options.signal.aborted) {
        logger.warn('semantic_provider_failed', { provider, error_code: error?.code || error?.name || 'UNKNOWN' });
      }
      return null;
    }
  }

  // Returns null when reranking is unavailable, so the vector order is kept.
  async function rerankPages(query, pages, signal) {
    try {
      const key = `rerank:${normalizeQuery(query)}:${pages.map((page) => page.id).join(',')}`;
      const scores = await raceAbort(
        callProvider('voyage', key, () => rerankDocuments(query, pages.map(toRerankDocument))),
        signal
      );
      return scores
        .map(({ index, relevance_score: relevance }) => ({ page: pages[index], score: relevance * 100 }))
        .filter(({ score }) => score >= RERANK_MIN_SCORE)
        .sort((left, right) => right.score - left.score)
        .map(({ page, score }) => toResult(
          page,
          { ai: score, vector: Math.round(page.similarity * 100) },
          score / 100
        ));
    } catch (error) {
      if (signal.aborted) throw error;
      logger.warn('semantic_rerank_failed', { error_code: error?.code || error?.name || 'UNKNOWN' });
      return null;
    }
  }

  async function search({ query, page, limit, filters = {}, includeHidden = false, rerank = false, signal }) {
    const options = { filters, includeHidden, signal };
    const matches = await Promise.all(['voyage', 'gemini'].map((provider) => searchProvider(provider, query, options)));
    signal.throwIfAborted();
    const available = matches.filter(Boolean);
    if (!available.length) throw new SemanticSearchUnavailableError();

    const pages = mergeMatches(available);
    const from = (page - 1) * limit;
    const partial = available.length < matches.length;
    if (rerank && pages.length) {
      // The window depends on the limit only, so every page of one search cuts the same ranking.
      const reranked = await rerankPages(query, pages.slice(0, Math.max(RERANK_WINDOW, limit)), signal);
      if (reranked) return { results: reranked.slice(from, from + limit), totalCount: reranked.length, partial };
    }
    return {
      results: pages.slice(from, from + limit).map((match) => toResult(
        match,
        { ai: 0, vector: Math.round(match.similarity * 100) }
      )),
      totalCount: pages.length,
      partial,
    };
  }

  async function searchWithEmbedding({ embedding, page, limit, filters = {}, includeHidden = false, signal }) {
    const pages = await matchPages('f2llm', embedding, { filters, includeHidden, signal });
    const from = (page - 1) * limit;
    return {
      results: pages.slice(from, from + limit).map((match) => {
        const vector = Math.round(match.similarity * 100);
        return { ...toResult(match, { ai: 0, vector, local: vector }), sources: ['f2llm-browser-ft'] };
      }),
      totalCount: pages.length,
    };
  }

  return { search, searchWithEmbedding };
}

module.exports = { SemanticSearchUnavailableError, createSemanticSearch, matchesMetadata };
