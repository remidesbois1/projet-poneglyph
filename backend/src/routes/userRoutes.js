const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const { supabaseAdmin } = require('../config/supabaseClient');
const { fetchPage } = require('../utils/supabaseQueries');
const { mangaQuerySchema, userBubblesQuerySchema, validateRequest } = require('../validation/requestSchemas');

const MAX_REJECTED_PAGES = 200;

router.get('/bulles', authMiddleware, validateRequest({ query: userBubblesQuerySchema }), async (req, res) => {
    const { page, limit, manga } = req.validated.query;
    const from = (page - 1) * limit;

    try {
        const { rows, total } = await fetchPage((options) => {
            let query = supabaseAdmin
                .from('bulles')
                .select(`
                    id, texte_propose, statut, created_at, commentaire_moderation, x, y, w, h, order,
                    pages!inner (
                        id, numero_page, statut,
                        chapitres!inner ( numero, tomes!inner ( numero, mangas!inner ( slug, titre ) ) )
                    )
                `, options)
                .eq('id_user_createur', req.user.id);
            if (manga) query = query.eq('pages.chapitres.tomes.mangas.slug', manga);
            return query.order('created_at', { ascending: false }).order('id', { ascending: false });
        }, { from, to: from + limit - 1 });

        res.status(200).json({ results: rows, totalCount: total });
    } catch (error) {
        console.error('Erreur liste des soumissions:', error);
        res.status(500).json({ error: "Erreur lors de la récupération de vos soumissions." });
    }
});

// Pages sent back by a moderator that contain at least one bubble of the user.
router.get('/pages-refusees', authMiddleware, validateRequest({ query: mangaQuerySchema }), async (req, res) => {
    const { manga } = req.validated.query;
    try {
        let query = supabaseAdmin
            .from('pages')
            .select(`
                id, numero_page, commentaire_moderation,
                chapitres!inner ( numero, tomes!inner ( numero, mangas!inner ( slug, titre ) ) ),
                bulles!inner ( id )
            `)
            .eq('statut', 'in_progress')
            .not('commentaire_moderation', 'is', null)
            .eq('bulles.id_user_createur', req.user.id);
        if (manga) query = query.eq('chapitres.tomes.mangas.slug', manga);
        const { data, error } = await query
            .limit(1, { referencedTable: 'bulles' })
            .order('id', { ascending: true })
            .limit(MAX_REJECTED_PAGES);
        if (error) throw error;
        res.status(200).json(data.map(({ bulles, ...page }) => page));
    } catch (error) {
        console.error('Erreur liste des pages refusées:', error);
        res.status(500).json({ error: "Erreur lors de la récupération de vos pages à corriger." });
    }
});

module.exports = router;
