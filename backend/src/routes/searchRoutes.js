const express = require('express');
const { supabaseAdmin } = require('../config/supabaseClient');
const { optionalAuthMiddleware } = require('../middleware/auth');
const { createProviderBudget, createSemanticSearchLimiter } = require('../middleware/semanticSearchLimits');
const { generateVoyageEmbedding, rerankVoyage } = require('../utils/voyageClient');
const { generateGeminiEmbedding } = require('../utils/geminiClient');
const { VALIDATED_BUBBLE_STATUS, getPageImagePath } = require('../utils/publicMedia');
const {
    buildCandidateTokenQueries,
    buildInformativeTokens,
    normalizeQueryBubbles,
    rankOcrPageCandidatesWithBudget,
} = require('../utils/ocrPageSearch');
const { isPageHidden, isStaffRequest } = require('../utils/mangaVisibility');
const { createRequestAbort } = require('../utils/requestAbort');
const { chunkArray, isMissingFunction } = require('../utils/supabaseQueries');
const { searchValidatedBubbles } = require('../services/keywordSearch');
const { OcrSearchBudgetError, createOcrCandidateSearch } = require('../services/ocrCandidateSearch');
const {
    SemanticSearchUnavailableError,
    createSemanticSearch,
    matchesMetadata,
} = require('../services/semanticSearch');
const {
    f2llmSearchBodySchema,
    ocrSearchBodySchema,
    searchContextQuerySchema,
    searchQuerySchema,
    validateRequest,
} = require('../validation/requestSchemas');

const OCR_CANDIDATE_TOKEN_LIMIT = 12;
const OCR_CANDIDATE_QUERY_LIMIT = 48;
const OCR_MAX_CANDIDATE_PAGES = 600;
const OCR_TOTAL_BUDGET_MS = 2_000;

async function fetchCandidatePages(client, pageIds, signal) {
    const batches = await Promise.all(chunkArray(pageIds, 200).map(async (chunk) => {
        const { data, error } = await client
            .from('pages')
            .select(`
                id,
                numero_page,
                description,
                chapitres (
                    numero,
                    tomes (
                        numero,
                        mangas (
                            slug,
                            enabled
                        )
                    )
                ),
                bulles (
                    id,
                    id_page,
                    texte_propose,
                    x,
                    y,
                    w,
                    h,
                    order
                )
            `)
            .in('id', chunk)
            .eq('bulles.statut', VALIDATED_BUBBLE_STATUS)
            .abortSignal(signal);

        if (error) throw error;
        return data;
    }));

    return batches.flat();
}

function formatOcrPageResult(pageRecord, provider) {
    const chapitre = pageRecord.chapitres;
    const tome = chapitre.tomes;
    const content = pageRecord.matches?.length
        ? pageRecord.matches.map(match => match.matched_text).join(' / ')
        : '';

    return {
        type: 'ocr',
        id: `page-${pageRecord.id}`,
        page_id: pageRecord.id,
        url_image: getPageImagePath(pageRecord.id),
        content,
        context: `Tome ${tome.numero} - Chap. ${chapitre.numero} - Page ${pageRecord.numero_page}`,
        scores: {
            ocr: Math.round(pageRecord.score * 100),
            text: Math.round((pageRecord.scoreBreakdown?.text || 0) * 100),
            layout: Math.round((pageRecord.scoreBreakdown?.layout || 0) * 100),
        },
        similarity: pageRecord.score,
        ocr: {
            provider,
            matched_count: pageRecord.scoreBreakdown?.matched_count || 0,
            query_count: pageRecord.scoreBreakdown?.query_count || 0,
            matches: pageRecord.matches || [],
        },
    };
}

function formatBubbleResult({ pages: page, ...bubble }) {
    const { chapitres: chapitre } = page;
    return {
        type: 'bubble',
        id: bubble.id,
        page_id: page.id,
        url_image: getPageImagePath(page.id),
        coords: { x: bubble.x, y: bubble.y, w: bubble.w, h: bubble.h },
        content: bubble.texte_propose,
        context: `Tome ${chapitre.tomes.numero} - Chap. ${chapitre.numero} - Page ${page.numero_page}`,
    };
}

function createSearchRouter({
    client = supabaseAdmin,
    optionalAuth = optionalAuthMiddleware,
    semanticLimiter = createSemanticSearchLimiter(),
    ocrCandidateSearch = createOcrCandidateSearch({ client }),
    semanticSearch = createSemanticSearch({
        client,
        embedders: {
            voyage: (query) => generateVoyageEmbedding(query, 'query'),
            gemini: (query) => generateGeminiEmbedding(query, 'RETRIEVAL_QUERY'),
        },
        rerank: rerankVoyage,
        budget: createProviderBudget(),
    }),
} = {}) {
const router = express.Router();

router.post('/ocr-match', optionalAuth, validateRequest({ body: ocrSearchBodySchema, query: searchContextQuerySchema }), async (req, res) => {
    const {
        bubbles,
        page,
        limit,
        manga,
        characters,
        arc,
        tome,
        provider,
    } = req.validated.body;

    const queryBubbles = normalizeQueryBubbles(bubbles);
    if (!queryBubbles.some(bubble => bubble.content)) {
        return res.status(400).json({ error: "Aucun texte OCR exploitable dans l'image." });
    }

    const filters = { manga: manga || req.validated.query.manga || null, tome: tome || null, characters, arc };
    const offset = (page - 1) * limit;
    const startedAt = Date.now();
    const budget = createRequestAbort(res, { timeoutMs: OCR_TOTAL_BUDGET_MS });

    try {
        const includeHidden = await isStaffRequest(req, client);
        const informativeTokens = buildInformativeTokens(queryBubbles);
        const tokenQueries = buildCandidateTokenQueries(queryBubbles, OCR_CANDIDATE_TOKEN_LIMIT)
            .slice(0, OCR_CANDIDATE_QUERY_LIMIT);
        const candidateLookup = await ocrCandidateSearch.getCandidates({
            terms: tokenQueries,
            filters,
            signal: budget.signal,
        });
        const candidatePageIds = candidateLookup.rows.map(row => row.page_id);
        if (!candidatePageIds.length) {
            return res.json({
                results: [],
                totalCount: 0,
                ocr: {
                    provider,
                    queryBubblesCount: queryBubbles.length,
                    candidatePagesCount: 0,
                    rankedPagesCount: 0,
                    topScore: 0,
                    cacheHit: candidateLookup.cacheHit,
                },
            });
        }

        const candidatePages = (await fetchCandidatePages(client, candidatePageIds, budget.signal)).filter(candidate => (
            (includeHidden || !isPageHidden(candidate))
            && (!filters.manga || candidate.chapitres.tomes.mangas.slug === filters.manga)
            && (!filters.tome || candidate.chapitres.tomes.numero === filters.tome)
            && matchesMetadata(candidate, filters)
        ));

        const ranking = rankOcrPageCandidatesWithBudget(queryBubbles, candidatePages, {
            limit: OCR_MAX_CANDIDATE_PAGES,
            deadline: startedAt + OCR_TOTAL_BUDGET_MS,
        });
        if (ranking.budgetExceeded) {
            throw new OcrSearchBudgetError('OCR candidate ranking exceeded its time budget.');
        }
        const rankedPages = ranking.results;

        res.json({
            results: rankedPages.slice(offset, offset + limit).map(candidate => formatOcrPageResult(candidate, provider)),
            totalCount: rankedPages.length,
            ocr: {
                provider,
                queryBubblesCount: queryBubbles.length,
                candidatePagesCount: candidatePageIds.length,
                rankedPagesCount: rankedPages.length,
                topScore: rankedPages[0]?.score || 0,
                tokens: informativeTokens,
                candidateQueries: tokenQueries.map(query => query.term),
                cacheHit: candidateLookup.cacheHit,
            },
        });
    } catch (error) {
        if (budget.clientGone()) return undefined;
        console.error('Erreur recherche OCR:', error);
        if (error instanceof OcrSearchBudgetError || budget.timedOut()) {
            return res.status(504).json({
                error: "La recherche OCR a dépassé son budget de calcul.",
                code: 'OCR_SEARCH_BUDGET_EXCEEDED',
            });
        }
        // Removable once 2026-12-23_03_indexes_and_search.sql is applied.
        if (isMissingFunction(error)) {
            return res.status(503).json({
                error: "La recherche par image n’est pas encore disponible. Utilisez la recherche par texte en attendant.",
                code: 'OCR_SEARCH_UNAVAILABLE',
            });
        }
        return res.status(500).json({ error: "Erreur recherche OCR" });
    } finally {
        budget.cleanup();
    }
});

router.post('/f2llm-local', optionalAuth, validateRequest({ body: f2llmSearchBodySchema, query: searchContextQuerySchema }), async (req, res) => {
    const { embedding, page, limit, characters, arc, tome } = req.validated.body;
    const request = createRequestAbort(res);
    try {
        return res.json(await semanticSearch.searchWithEmbedding({
            embedding,
            page,
            limit,
            filters: { manga: req.validated.query.manga, tome, characters, arc },
            includeHidden: await isStaffRequest(req, client),
            signal: request.signal,
        }));
    } catch (error) {
        if (request.clientGone()) return undefined;
        console.error('Erreur recherche F2LLM:', error);
        return res.status(500).json({ error: "Erreur recherche F2LLM" });
    } finally {
        request.cleanup();
    }
});

router.get('/', optionalAuth, validateRequest({ query: searchQuerySchema }), semanticLimiter, async (req, res) => {
    const { q, page, limit, mode, characters, arc, tome, manga, rerank, local_only: localOnly, localOnly: legacyLocalOnly } = req.validated.query;
    if (mode === 'semantic' && (localOnly || legacyLocalOnly)) {
        return res.status(400).json({
            error: "Local Only doit envoyer un embedding F2LLM calculé dans le navigateur via POST /api/search/f2llm-local."
        });
    }

    const request = createRequestAbort(res);
    try {
        const filters = { manga, tome, characters, arc };
        const includeHidden = await isStaffRequest(req, client);
        if (mode === 'semantic') {
            const { partial, ...found } = await semanticSearch.search({
                query: q, page, limit, filters, includeHidden, rerank, signal: request.signal,
            });
            return res.json(partial ? { ...found, partial } : found);
        }

        const from = (page - 1) * limit;
        const { rows, total } = await searchValidatedBubbles({
            query: q, ...filters, includeHidden, from, to: from + limit - 1, signal: request.signal,
        }, client);
        return res.json({ results: rows.map(formatBubbleResult), totalCount: total });
    } catch (error) {
        if (request.clientGone()) return undefined;
        console.error('Erreur moteur de recherche:', error);
        if (error instanceof SemanticSearchUnavailableError) {
            return res.status(503).json({
                error: "La recherche sémantique est momentanément indisponible. Essayez la recherche par mots.",
                code: error.code,
            });
        }
        return res.status(500).json({ error: "Erreur moteur de recherche" });
    } finally {
        request.cleanup();
    }
});

return router;
}

module.exports = createSearchRouter();
module.exports.createSearchRouter = createSearchRouter;
