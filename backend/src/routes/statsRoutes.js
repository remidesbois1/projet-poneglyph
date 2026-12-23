const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabaseClient');
const { VALIDATED_BUBBLE_STATUS } = require('../utils/publicMedia');
const { iterateById } = require('../utils/keysetPagination');

const LANDING_TTL_MS = 60 * 60 * 1000;

let landing = null;
let landingExpiresAt = 0;
let pendingLanding = null;

async function countValidatedText(buildQuery) {
    let bubbles = 0;
    let words = 0;
    for await (const { texte_propose: text } of iterateById(buildQuery, { batchSize: 1000 })) {
        bubbles += 1;
        words += text.trim().split(/\s+/).length;
    }
    return { bubbles, words };
}

async function computeLandingStats() {
    const [chapters, pages, bubbles] = await Promise.all([
        supabaseAdmin
            .from('chapitres')
            .select('id, tomes!inner(mangas!inner(slug))', { count: 'exact', head: true })
            .eq('tomes.mangas.enabled', true),
        supabaseAdmin
            .from('pages')
            .select('id, chapitres!inner(tomes!inner(mangas!inner(slug)))', { count: 'exact', head: true })
            .eq('chapitres.tomes.mangas.enabled', true),
        countValidatedText(() => supabaseAdmin
            .from('bulles')
            .select('id, texte_propose, pages!inner(chapitres!inner(tomes!inner(mangas!inner(slug))))')
            .eq('statut', VALIDATED_BUBBLE_STATUS)
            .eq('pages.chapitres.tomes.mangas.enabled', true)
            .neq('texte_propose', '')),
    ]);
    if (chapters.error) throw chapters.error;
    if (pages.error) throw pages.error;

    return {
        chapters: chapters.count,
        pages: pages.count,
        ...bubbles,
    };
}

router.get('/landing', async (_req, res) => {
    if (Date.now() >= landingExpiresAt) {
        pendingLanding ||= computeLandingStats()
            .then((stats) => {
                landing = stats;
                landingExpiresAt = Date.now() + LANDING_TTL_MS;
            })
            .finally(() => { pendingLanding = null; });
        try {
            await pendingLanding;
        } catch (error) {
            console.error('Erreur statistiques d’accueil:', error);
            if (!landing) return res.status(500).json({ error: 'Statistiques indisponibles.' });
        }
    }
    return res.status(200).json(landing);
});

router.get('/summary', async (_req, res) => {
    try {
        const { data, error } = await supabaseAdmin.rpc('get_summary_stats');
        if (error) throw error;
        res.status(200).json(data[0]);
    } catch (error) {
        console.error('Erreur statistiques globales:', error);
        res.status(500).json({ error: 'Statistiques indisponibles.' });
    }
});

router.get('/top-contributors', async (_req, res) => {
    try {
        const { data, error } = await supabaseAdmin.rpc('get_top_contributors', { limit_count: 10 });
        if (error) throw error;
        // Public route: internal account ids stay out of the response.
        res.status(200).json(data.map(({ username, bounty }) => ({ username, bounty })));
    } catch (error) {
        console.error('Erreur classement des contributeurs:', error);
        res.status(500).json({ error: 'Classement indisponible.' });
    }
});

module.exports = router;
