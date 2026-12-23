const express = require('express');
const { supabaseAdmin } = require('../../config/supabaseClient');
const { searchValidatedBubbles } = require('../../services/keywordSearch');
const { VALIDATED_BUBBLE_STATUS, getPageImagePath } = require('../../utils/publicMedia');
const { MAX_SEARCH_QUERY_LENGTH } = require('../../validation/requestSchemas');
const { parsePositiveInteger } = require('../v2/publicRoutes');

// v1 predates multi-series support and its URLs carry no series: it only ever serves this one.
const LEGACY_SERIES_SLUG = 'one-piece';
const DEPRECATED_AT = Date.UTC(2026, 7, 4) / 1000;
const SUNSET = new Date(Date.UTC(2027, 11, 31)).toUTCString();
const MAX_QUOTE_LENGTH = 500;

function deprecationHeaders(_req, res, next) {
    res.set('Deprecation', `@${DEPRECATED_AT}`);
    res.set('Sunset', SUNSET);
    res.append('Link', '</openapi.json>; rel="successor-version"');
    next();
}

function handle(route, handler) {
    return async (req, res) => {
        try {
            await handler(req, res);
        } catch (error) {
            if (error?.statusCode === 400) return res.status(400).json({ error: error.message });
            console.error(`Public API v1 error (${route}):`, error);
            return res.status(500).json({ error: 'Internal Server Error' });
        }
    };
}

// Restricts a query to the legacy series, through the path leading from its table to mangas.
function inLegacySeries(query, mangaPath) {
    return query.eq(`${mangaPath}.slug`, LEGACY_SERIES_SLUG).eq(`${mangaPath}.enabled`, true);
}

function parseMetadata(description) {
    try {
        const parsed = typeof description === 'string' ? JSON.parse(description) : description;
        return parsed?.metadata || { arc: null, characters: [] };
    } catch {
        return { arc: null, characters: [] };
    }
}

function createPublicV1Router({ client = supabaseAdmin } = {}) {
const router = express.Router();
router.use(deprecationHeaders);

async function unwrap(query) {
    const { data, error } = await query;
    if (error) throw error;
    return data;
}

async function countRows(query) {
    const { count, error } = await query;
    if (error) throw error;
    return count;
}

function countValidatedBubbles(textFilter = (query) => query.neq('texte_propose', '')) {
    return countRows(textFilter(inLegacySeries(
        client
            .from('bulles')
            .select('id, pages!inner(chapitres!inner(tomes!inner(mangas!inner(slug))))', { count: 'exact', head: true }),
        'pages.chapitres.tomes.mangas'
    ).eq('statut', VALIDATED_BUBBLE_STATUS)));
}

router.get('/status', (req, res) => {
    res.json({
        status: 'online',
        message: 'Projet Poneglyph Public API v1 (deprecated)',
        your_ip: req.clientIp
    });
});

router.get('/tomes', handle('tomes', async (_req, res) => {
    const tomes = await unwrap(inLegacySeries(
        client.from('tomes').select('id, numero, titre, cover_url, mangas!inner(slug)'),
        'mangas'
    ).order('numero', { ascending: true }));
    res.json({
        data: tomes.map(({ mangas, ...tome }) => tome),
        meta: { count: tomes.length }
    });
}));

router.get('/tomes/:tomeNumero/chapters', handle('chapters', async (req, res) => {
    const numero = parsePositiveInteger(req.params.tomeNumero, 'tomeNumero');
    const tome = await unwrap(inLegacySeries(
        client.from('tomes').select('id, mangas!inner(slug), chapitres(id, numero, titre)'),
        'mangas'
    )
        .eq('numero', numero)
        .order('numero', { referencedTable: 'chapitres', ascending: true })
        .maybeSingle());
    if (!tome) return res.status(404).json({ error: 'Tome not found' });

    return res.json({
        tome: numero,
        data: tome.chapitres,
        meta: { count: tome.chapitres.length }
    });
}));

router.get('/search', handle('search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2 || q.length > MAX_SEARCH_QUERY_LENGTH) {
        return res.status(400).json({ error: `Query 'q' is required (2 to ${MAX_SEARCH_QUERY_LENGTH} chars).` });
    }
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 50);

    const { rows } = await searchValidatedBubbles({
        query: q,
        manga: LEGACY_SERIES_SLUG,
        from: 0,
        to: limit - 1,
    }, client);
    return res.json({
        query: q,
        results: rows.map(({ id, texte_propose: content, pages: page }) => ({
            id,
            type: 'bubble',
            content,
            url: getPageImagePath(page.id),
            context: {
                tome: page.chapitres.tomes.numero,
                chapter: page.chapitres.numero,
                page: page.numero_page
            }
        })),
        meta: { count: rows.length }
    });
}));

router.get('/stats', handle('stats', async (_req, res) => {
    const count = (table, select, mangaPath) => countRows(inLegacySeries(
        client.from(table).select(select, { count: 'exact', head: true }),
        mangaPath
    ));
    const [tomes, chapters, pages, bubbles] = await Promise.all([
        count('tomes', 'id, mangas!inner(slug)', 'mangas'),
        count('chapitres', 'id, tomes!inner(mangas!inner(slug))', 'tomes.mangas'),
        count('pages', 'id, chapitres!inner(tomes!inner(mangas!inner(slug)))', 'chapitres.tomes.mangas'),
        countValidatedBubbles(),
    ]);
    res.json({ tomes, chapters, pages, bubbles, last_updated: new Date().toISOString() });
}));

router.get('/quotes/random', handle('random', async (req, res) => {
    const minLength = parsePositiveInteger(req.query.min_length, 'min_length', { max: MAX_QUOTE_LENGTH, fallback: 15 });
    // In LIKE, each "_" is exactly one character: the database only counts long enough quotes.
    const longEnough = (query) => query.like('texte_propose', `${'_'.repeat(minLength)}%`);

    const count = await countValidatedBubbles(longEnough);
    if (!count) return res.status(404).json({ error: 'No quotes found.' });

    const offset = Math.floor(Math.random() * count);
    const [quote] = await unwrap(longEnough(inLegacySeries(
        client
            .from('bulles')
            .select('id, texte_propose, pages!inner(numero_page, chapitres!inner(numero, tomes!inner(numero, mangas!inner(slug))))'),
        'pages.chapitres.tomes.mangas'
    ).eq('statut', VALIDATED_BUBBLE_STATUS))
        .order('id', { ascending: true })
        .range(offset, offset));
    if (!quote) return res.status(404).json({ error: 'No quotes found.' });

    return res.json({
        id: quote.id,
        content: quote.texte_propose,
        context: {
            tome: quote.pages.chapitres.tomes.numero,
            chapter: quote.pages.chapitres.numero,
            page: quote.pages.numero_page
        }
    });
}));

router.get('/chapters/:numero', handle('chapter detail', async (req, res) => {
    const numero = parsePositiveInteger(req.params.numero, 'numero');
    const chapter = await unwrap(inLegacySeries(
        client
            .from('chapitres')
            .select('id, numero, titre, tomes!inner(numero, titre, cover_url, mangas!inner(slug)), pages(id, bulles(count))'),
        'tomes.mangas'
    )
        .eq('numero', numero)
        .eq('pages.bulles.statut', VALIDATED_BUBBLE_STATUS)
        .order('id', { ascending: true })
        .limit(1)
        .maybeSingle());
    if (!chapter) return res.status(404).json({ error: 'Chapter not found' });

    return res.json({
        numero: chapter.numero,
        titre: chapter.titre,
        tome: {
            numero: chapter.tomes.numero,
            titre: chapter.tomes.titre,
            cover_url: chapter.tomes.cover_url
        },
        stats: {
            pages: chapter.pages.length,
            bubbles: chapter.pages.reduce((total, page) => total + (page.bulles[0]?.count ?? 0), 0)
        }
    });
}));

router.get('/chapters/:chapterNo/pages/:pageNo', handle('page bubbles', async (req, res) => {
    const chapterNumber = parsePositiveInteger(req.params.chapterNo, 'chapterNo');
    const pageNumber = parsePositiveInteger(req.params.pageNo, 'pageNo');
    const page = await unwrap(inLegacySeries(
        client
            .from('pages')
            .select('id, description, chapitres!inner(numero, tomes!inner(numero, mangas!inner(slug)))'),
        'chapitres.tomes.mangas'
    )
        .eq('chapitres.numero', chapterNumber)
        .eq('numero_page', pageNumber)
        .order('id', { ascending: true })
        .limit(1)
        .maybeSingle());
    if (!page) return res.status(404).json({ error: 'Page not found (check chapter and page numbers)' });

    const bubbles = await unwrap(client
        .from('bulles')
        .select('id, texte_propose, order')
        .eq('id_page', page.id)
        .eq('statut', VALIDATED_BUBBLE_STATUS)
        .order('order', { ascending: true })
        .order('id', { ascending: true }));

    return res.json({
        context: {
            tome: page.chapitres.tomes.numero,
            chapter: chapterNumber,
            page: pageNumber,
            image_url: `${req.protocol}://${req.get('host')}${getPageImagePath(page.id)}`
        },
        metadata: parseMetadata(page.description),
        bubbles: bubbles
            .filter((bubble) => bubble.texte_propose?.trim())
            .map((bubble) => ({ id: bubble.id, content: bubble.texte_propose, order: bubble.order }))
    });
}));

return router;
}

module.exports = createPublicV1Router();
module.exports.createPublicV1Router = createPublicV1Router;
