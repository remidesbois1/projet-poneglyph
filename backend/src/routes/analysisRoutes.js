const express = require('express');
const router = express.Router();
const { authMiddleware, roleCheck } = require('../middleware/auth');
const { supabaseAdmin } = require('../config/supabaseClient');
const { generateVoyageEmbedding } = require('../utils/voyageClient');
const { generateGeminiEmbedding } = require('../utils/geminiClient');
const { generateF2llmEmbedding } = require('../utils/f2llmClient');
const { buildPageEmbeddingText } = require('../utils/pageEmbeddingText');

router.post('/page-description', authMiddleware, roleCheck(['Admin', 'Modo']), async (req, res) => {
    const { id_page, description } = req.body;

    if (!id_page || !description) {
        return res.status(400).json({ error: 'Données manquantes (id_page ou description).' });
    }

    try {
        let jsonDesc = description;
        if (typeof description === 'string') {
            try {
                jsonDesc = JSON.parse(description);
            } catch (e) {
                return res.status(400).json({ error: "Invalid JSON description format." });
            }
        }

        if (typeof jsonDesc !== 'object' || jsonDesc === null) {
            return res.status(400).json({ error: "Description must be a valid JSON object." });
        }

        const { data: pageData, error: pageError } = await supabaseAdmin
            .from('pages')
            .select('url_image, bulles(texte_propose, statut, order)')
            .eq('id', id_page)
            .maybeSingle();
        if (pageError) throw pageError;
        if (!pageData) return res.status(404).json({ error: 'Page introuvable.' });

        const embeddingText = buildPageEmbeddingText({
            description: jsonDesc,
            bulles: [...(pageData.bulles || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
        });
        const generators = {
            embedding_voyage: () => generateVoyageEmbedding(embeddingText, 'document'),
            embedding_gemini: () => generateGeminiEmbedding(embeddingText, 'RETRIEVAL_DOCUMENT', pageData.url_image || null),
            embedding_f2llm: () => generateF2llmEmbedding(embeddingText, 'document'),
        };
        // A failed provider keeps the previous vector: a null would drop the page from that search engine.
        const vectors = {};
        const missingEmbeddings = [];
        if (embeddingText) {
            await Promise.all(Object.entries(generators).map(async ([column, generate]) => {
                try {
                    vectors[column] = await generate();
                } catch (e) {
                    missingEmbeddings.push(column);
                    console.error(`Erreur ${column}:`, e.message);
                }
            }));
        }

        const { error } = await supabaseAdmin
            .from('pages')
            .update({ description: jsonDesc, ...vectors })
            .eq('id', id_page);

        if (error) throw error;

        res.status(200).json({
            success: true,
            message: missingEmbeddings.length
                ? 'Description enregistrée. Certains vecteurs n’ont pas pu être recalculés.'
                : 'Description et vecteurs mis à jour.',
            missing_embeddings: missingEmbeddings,
        });

    } catch (error) {
        console.error("Erreur sauvegarde description:", error);
        res.status(500).json({ error: error.message || "Erreur interne." });
    }
});

router.get('/metadata-suggestions', async (req, res) => {
    const { manga } = req.query;
    try {
        let query = supabaseAdmin
            .from('pages')
            .select('description, chapitres!inner(tomes!inner(mangas!inner(slug)))')
            .not('description', 'is', null);

        if (manga) {
            query = query.eq('chapitres.tomes.mangas.slug', manga);
        }

        const { data, error } = await query;

        const characters = new Set();
        const arcs = new Set();

        data.forEach(item => {
            let desc = item.description;
            if (typeof desc === 'string') {
                try { desc = JSON.parse(desc); } catch (e) { return; }
            }

            if (desc?.metadata) {
                if (Array.isArray(desc.metadata.characters)) {
                    desc.metadata.characters.forEach(c => {
                        if (c && typeof c === 'string') characters.add(c.trim());
                    });
                }
                if (desc.metadata.arc && typeof desc.metadata.arc === 'string') {
                    arcs.add(desc.metadata.arc.trim());
                }
            }
        });

        res.status(200).json({
            characters: Array.from(characters).sort((a, b) => a.localeCompare(b)),
            arcs: Array.from(arcs).sort((a, b) => a.localeCompare(b))
        });
    } catch (error) {
        console.error("Erreur suggestions:", error);
        res.status(500).json({ error: "Erreur lors de la récupération des suggestions." });
    }
});

module.exports = router;
