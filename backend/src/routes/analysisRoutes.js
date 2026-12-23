const express = require('express');
const { supabaseAdmin } = require('../config/supabaseClient');
const { authMiddleware, roleCheck } = require('../middleware/auth');
const { EMBEDDING_PROVIDERS, generatePageVector, savePageVectors } = require('../services/pageEmbeddings');
const { iterateById } = require('../utils/keysetPagination');
const { logger } = require('../utils/logger');
const { buildPageEmbeddingText, normalizePageDescription, parseDescription } = require('../utils/pageEmbeddingText');
const { pageDescriptionBodySchema } = require('../validation/adminSchemas');
const { mangaQuerySchema, validateRequest } = require('../validation/requestSchemas');

const router = express.Router();

router.post('/page-description', authMiddleware, roleCheck(['Admin', 'Modo']), validateRequest({ body: pageDescriptionBodySchema }), async (req, res) => {
    const { id_page: pageId } = req.validated.body;
    let description;
    try {
        description = normalizePageDescription(req.validated.body.description);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }

    try {
        const { data: page, error: pageError } = await supabaseAdmin
            .from('pages')
            .select('url_image, bulles(texte_propose, statut, order)')
            .eq('id', pageId)
            .maybeSingle();
        if (pageError) throw pageError;
        if (!page) return res.status(404).json({ error: 'Page introuvable.' });

        const text = buildPageEmbeddingText({ description, bulles: page.bulles });
        // A failed provider keeps the previous vector: a null would drop the page from that search engine.
        const vectors = {};
        const missingEmbeddings = [];
        await Promise.all(Object.entries(EMBEDDING_PROVIDERS).map(async ([provider, { column, isAvailable }]) => {
            // F2LLM is optional: without its model, nothing is missing.
            if (provider === 'f2llm' && !isAvailable()) return;
            try {
                vectors[column] = await generatePageVector(provider, text, page.url_image);
            } catch (error) {
                missingEmbeddings.push(column);
                logger.error('page_embedding_failed', {
                    page_id: pageId, providers: [provider], error_code: error?.response?.status || error?.code || error?.name,
                });
            }
        }));

        if (!await savePageVectors(supabaseAdmin, pageId, vectors, { description })) {
            return res.status(404).json({ error: 'Page introuvable.' });
        }

        return res.status(200).json({
            success: true,
            message: missingEmbeddings.length
                ? 'Description enregistrée. Certains vecteurs n’ont pas pu être recalculés.'
                : 'Description et vecteurs mis à jour.',
            missing_embeddings: missingEmbeddings,
        });
    } catch (error) {
        logger.error('page_description_save_failed', { page_id: pageId, error_code: error?.code || error?.name });
        return res.status(500).json({ error: 'Erreur lors de l’enregistrement de la description.' });
    }
});

router.get('/metadata-suggestions', validateRequest({ query: mangaQuerySchema }), async (req, res) => {
    const { manga } = req.validated.query;
    try {
        const characters = new Set();
        const arcs = new Set();
        const collect = (set, value) => {
            const name = typeof value === 'string' ? value.trim() : '';
            if (name) set.add(name);
        };
        const selectDescriptions = () => {
            const query = supabaseAdmin
                .from('pages')
                .select('id, description, chapitres!inner(tomes!inner(mangas!inner(slug)))')
                .not('description', 'is', null);
            return manga ? query.eq('chapitres.tomes.mangas.slug', manga) : query;
        };

        for await (const page of iterateById(selectDescriptions)) {
            const { metadata } = parseDescription(page.description);
            if (Array.isArray(metadata?.characters)) metadata.characters.forEach((name) => collect(characters, name));
            collect(arcs, metadata?.arc);
        }

        const sort = (names) => [...names].sort((a, b) => a.localeCompare(b));
        res.status(200).json({ characters: sort(characters), arcs: sort(arcs) });
    } catch (error) {
        logger.error('metadata_suggestions_failed', { error_code: error?.code || error?.name });
        res.status(500).json({ error: 'Erreur lors de la récupération des suggestions.' });
    }
});

module.exports = router;
