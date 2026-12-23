const express = require('express');
const router = express.Router();
const { authMiddleware, roleCheck } = require('../middleware/auth');
const { supabaseAdmin } = require('../config/supabaseClient');
const { getPageImagePath } = require('../utils/publicMedia');
const { iterateById } = require('../utils/keysetPagination');
const { PROPOSED_BUBBLE_STATUS, approvePages } = require('../services/moderation');
const {
    idParamsSchema,
    mangaQuerySchema,
    moderationCommentSchema,
    requiredMangaQuerySchema,
    validateRequest,
} = require('../validation/requestSchemas');

const STATUS_LABELS = {
    not_started: 'non commencée',
    in_progress: 'en cours',
    completed: 'terminée',
};

async function findPageStatus(id) {
    const { data, error } = await supabaseAdmin.from('pages').select('id, statut').eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
}

function sendNotPending(res, page) {
    if (!page) return res.status(404).json({ error: 'Page non trouvée.' });
    const label = STATUS_LABELS[page.statut];
    return res.status(409).json({
        error: `Cette page n’est plus en attente de validation${label ? ` : elle est ${label}` : ''}.`,
        statut: page.statut,
    });
}

router.get('/pages', authMiddleware, roleCheck(['Admin', 'Modo']), validateRequest({ query: mangaQuerySchema }), async (req, res) => {
    const { manga } = req.validated.query;
    try {
        const pages = await Array.fromAsync(iterateById(() => {
            let query = supabaseAdmin
                .from('pages')
                .select(`
                    id, numero_page, statut, created_at,
                    chapitres!inner ( numero, titre, tomes!inner ( numero, titre, mangas!inner ( slug, titre ) ) ),
                    bulles ( count )
                `)
                .eq('statut', 'pending_review')
                .eq('bulles.statut', PROPOSED_BUBBLE_STATUS);
            if (manga) query = query.eq('chapitres.tomes.mangas.slug', manga);
            return query;
        }));
        res.json(pages.map(({ bulles, ...page }) => ({
            ...page,
            url_image: getPageImagePath(page.id),
            pending_bubbles: bulles?.[0]?.count ?? 0,
        })));
    } catch (error) {
        console.error('Erreur liste des pages à valider:', error);
        res.status(500).json({ error: 'Impossible de récupérer les pages en attente.' });
    }
});

router.put('/pages/approve-all', authMiddleware, roleCheck(['Admin']), validateRequest({ query: requiredMangaQuerySchema }), async (req, res) => {
    const { manga } = req.validated.query;
    try {
        const pages = await Array.fromAsync(iterateById(() => supabaseAdmin
            .from('pages')
            .select('id, chapitres!inner(tomes!inner(mangas!inner(slug)))')
            .eq('statut', 'pending_review')
            .eq('chapitres.tomes.mangas.slug', manga)));
        const pageIds = pages.map((page) => page.id);
        const { approvedIds, publishedBubbles } = await approvePages({ pageIds, actorId: req.user.id });
        res.json({
            pages: approvedIds.length,
            publishedBubbles,
            failedPages: pageIds.length - approvedIds.length,
        });
    } catch (error) {
        console.error('Erreur validation globale des pages:', error);
        res.status(500).json({ error: 'La validation des pages a échoué. Rechargez la liste pour voir les pages restantes.' });
    }
});

router.put('/pages/:id/approve', authMiddleware, roleCheck(['Admin', 'Modo']), validateRequest({ params: idParamsSchema }), async (req, res) => {
    const { id } = req.validated.params;
    try {
        const page = await findPageStatus(id);
        if (page?.statut !== 'pending_review') return sendNotPending(res, page);

        const { approvedIds, publishedBubbles, failedBubbles } = await approvePages({ pageIds: [id], actorId: req.user.id });
        if (failedBubbles) {
            return res.status(409).json({
                error: `${failedBubbles} bulle${failedBubbles > 1 ? 's n’ont' : ' n’a'} pas pu être validée${failedBubbles > 1 ? 's' : ''}. La page reste en attente : réessayez.`,
                publishedBubbles,
                failedBubbles,
            });
        }
        if (!approvedIds.length) return sendNotPending(res, await findPageStatus(id));
        return res.json({ id, statut: 'completed', publishedBubbles });
    } catch (error) {
        console.error('Erreur validation de la page:', error);
        return res.status(500).json({ error: 'La validation de la page a échoué.' });
    }
});

router.put('/pages/:id/reject', authMiddleware, roleCheck(['Admin', 'Modo']), validateRequest({ params: idParamsSchema, body: moderationCommentSchema }), async (req, res) => {
    const { id } = req.validated.params;
    try {
        const { data, error } = await supabaseAdmin
            .from('pages')
            .update({ statut: 'in_progress', commentaire_moderation: req.validated.body.comment || null })
            .eq('id', id)
            .eq('statut', 'pending_review')
            .select('id, statut, commentaire_moderation')
            .maybeSingle();
        if (error) throw error;
        if (!data) return sendNotPending(res, await findPageStatus(id));

        const { count, error: countError } = await supabaseAdmin
            .from('bulles')
            .select('id', { count: 'exact', head: true })
            .eq('id_page', id)
            .eq('statut', PROPOSED_BUBBLE_STATUS);
        if (countError) console.error('Erreur comptage des bulles à reprendre:', countError);
        return res.json({ ...data, pendingBubbles: count ?? null });
    } catch (error) {
        console.error('Erreur refus de la page:', error);
        return res.status(500).json({ error: 'Le refus de la page a échoué.' });
    }
});

module.exports = router;
