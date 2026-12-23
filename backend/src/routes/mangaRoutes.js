const express = require('express');
const { supabaseAdmin } = require('../config/supabaseClient');
const { optionalAuthMiddleware } = require('../middleware/auth');
const { isStaffRequest } = require('../utils/mangaVisibility');
const { readPageImage } = require('../utils/pageStorage');
const { createImageThumbnail, getThumbnailWidth } = require('../utils/imageThumbnail');
const { cacheKey, getOrCreateImage, runImageJob } = require('../utils/imageCache');

const MANGA_COLUMNS = 'id, slug, titre, description, cover_url, enabled, created_at';

function createMangaRouter({
    supabaseClient = supabaseAdmin,
    optionalAuth = optionalAuthMiddleware,
    readImage = readPageImage,
    thumbnailImage = createImageThumbnail,
} = {}) {
const router = express.Router();

// Get all mangas
router.get('/', async (req, res) => {
    try {
        const { data, error } = await supabaseClient
            .from('mangas')
            .select(MANGA_COLUMNS)
            .eq('enabled', true)
            .order('titre', { ascending: true });

        if (error) throw error;

        res.json(data);
    } catch (error) {
        console.error("Erreur mangas:", error);
        res.status(500).json({ error: "Erreur serveur" });
    }
});

router.get('/:slug/cover/thumbnail', async (req, res) => {
    try {
        const { data: manga, error } = await supabaseClient
            .from('mangas')
            .select('cover_url')
            .eq('slug', req.params.slug)
            .eq('enabled', true)
            .maybeSingle();

        if (error) throw error;
        if (!manga?.cover_url) {
            return res.status(404).json({ error: "Couverture non trouvée" });
        }

        const width = getThumbnailWidth(req.query.width, 600);
        const thumbnailBuffer = await getOrCreateImage(cacheKey.cover({ path: manga.cover_url, width }), () => runImageJob(async () => {
            const { buffer } = await readImage(manga.cover_url);
            return thumbnailImage(buffer, { width });
        }));

        res.set('Content-Type', 'image/avif');
        res.set('Cache-Control', 'public, max-age=86400');
        res.set('Cross-Origin-Resource-Policy', 'cross-origin');
        res.send(thumbnailBuffer);
    } catch (error) {
        console.error("Erreur thumbnail couverture manga:", error);
        res.status(500).json({ error: "Erreur lors du traitement de la couverture" });
    }
});

// Get manga by slug
router.get('/:slug', optionalAuth, async (req, res) => {
    try {
        const { data, error } = await supabaseClient
            .from('mangas')
            .select(MANGA_COLUMNS)
            .eq('slug', req.params.slug)
            .maybeSingle();

        if (error) throw error;
        if (!data || (!data.enabled && !await isStaffRequest(req, supabaseClient))) return res.status(404).json({ error: "Manga non trouvé" });

        res.json(data);
    } catch (error) {
        console.error("Erreur manga:", error);
        res.status(500).json({ error: "Erreur serveur" });
    }
});

return router;
}

const router = createMangaRouter();

module.exports = router;
module.exports.createMangaRouter = createMangaRouter;
