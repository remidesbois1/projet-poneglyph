const express = require('express');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { supabaseAdmin } = require('../config/supabaseClient');
const { authMiddleware, optionalAuthMiddleware, roleCheck } = require('../middleware/auth');
const { createPublicPreviewImage } = require('../utils/protectedImage');
const {
    VALIDATED_BUBBLE_STATUS,
    toPageDto,
    toPublicBubbleDto,
} = require('../utils/publicMedia');
const { openPageImage, readPageImage } = require('../utils/pageStorage');
const { createImageThumbnail, createPageMiniature, getThumbnailWidth } = require('../utils/imageThumbnail');
const { mapBubbleMutationError } = require('../utils/bubblePermissions');
const {
    UnsupportedPageImageError,
    requirePageImageContentType,
    sniffPageImageBody,
} = require('../utils/pageImageMime');
const { listProposedBubbles, validateBubbles } = require('../services/moderation');
const { cacheKey, getOrCreateImage, getPageRevision, runImageJob } = require('../utils/imageCache');
const { PAGE_VISIBILITY_EMBED, canReadPage, isPageHidden } = require('../utils/mangaVisibility');
const {
    chapterPagesQuerySchema,
    idParamsSchema,
    pageStatusSchema,
    validateRequest,
} = require('../validation/requestSchemas');

async function streamImageBody(body, response) {
    if (!body) throw new Error('R2 returned an empty page object');
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
        response.end(body);
        return;
    }

    let readable = body;
    if (typeof body.pipe !== 'function') {
        if (typeof body.getReader === 'function') readable = Readable.fromWeb(body);
        else if (body[Symbol.asyncIterator]) readable = Readable.from(body);
        else if (typeof body.transformToByteArray === 'function') {
            response.end(Buffer.from(await body.transformToByteArray()));
            return;
        } else {
            throw new Error('R2 returned an unsupported page stream');
        }
    }

    await pipeline(readable, response);
}

function privateImageHeaders(_req, res, next) {
    res.set('Cache-Control', 'private, no-store');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.vary('Authorization');
    next();
}

function isUnsupportedPageImageError(error) {
    return error instanceof UnsupportedPageImageError || error?.code === 'UNSUPPORTED_PAGE_IMAGE';
}

function isExpectedPageStorageError(error) {
    return error?.code === 'PAGE_IMAGE_TOO_LARGE' || error?.code === 'PAGE_IMAGE_TIMEOUT';
}

function sendPrivateImageError(res, error, fallbackMessage) {
    if (isUnsupportedPageImageError(error)) {
        return res.status(415).json({ error: error.message });
    }
    if (isExpectedPageStorageError(error)) {
        return res.status(error.statusCode).json({ error: error.message });
    }
    return res.status(500).json({ error: fallbackMessage });
}

function createPageRouter({
    supabaseClient = supabaseAdmin,
    supabaseAdminClient = supabaseAdmin,
    requireAuth = authMiddleware,
    optionalAuth = optionalAuthMiddleware,
    requireRole = roleCheck,
    openImage = openPageImage,
    readImage = readPageImage,
    previewImage = createPublicPreviewImage,
    thumbnailImage = createImageThumbnail,
} = {}) {
const router = express.Router();

// Resolves the stored page, or answers for it: unknown and hidden pages both look missing.
async function findReadablePage(req, res, columns) {
    const { data: page, error } = await supabaseClient
        .from('pages')
        .select(columns)
        .eq('id', req.validated.params.id)
        .maybeSingle();
    if (error) throw error;
    if (page && await canReadPage(req, page, supabaseClient)) return page;
    res.status(404).json({ error: "Page non trouvée" });
    return null;
}

const findPageImage = (req, res) => findReadablePage(req, res, `url_image, ${PAGE_VISIBILITY_EMBED}`);

async function getPreviewSource(pageId) {
    const { data: bubbles, error } = await supabaseClient
        .from('bulles')
        .select('x, y, w, h')
        .eq('id_page', pageId)
        .eq('statut', VALIDATED_BUBBLE_STATUS)
        .order('id', { ascending: true });
    if (error) throw error;
    return { bubbles, revision: getPageRevision(bubbles) };
}

function getPreview(pageId, page, { bubbles, revision }) {
    return getOrCreateImage(cacheKey.pagePreview({ pageId, revision }), () => runImageJob(async () => {
        const { buffer } = await readImage(page.url_image);
        return previewImage(buffer, bubbles);
    }));
}

function sendPublicImage(res, page, buffer) {
    res.set('Content-Type', 'image/avif');
    // Only staff reach a hidden page: no shared cache may keep its image.
    res.set('Cache-Control', isPageHidden(page) ? 'private, no-store' : 'public, max-age=86400');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
}

const validatePageId = validateRequest({ params: idParamsSchema });

router.get('/', optionalAuth, validateRequest({ query: chapterPagesQuerySchema }), async (req, res) => {
    try {
        const { data, error } = await supabaseClient
            .from('pages')
            .select(`id, id_chapitre, numero_page, statut, ${PAGE_VISIBILITY_EMBED}`)
            .eq('id_chapitre', req.validated.query.id_chapitre)
            .order('numero_page', { ascending: true });
        if (error) throw error;
        if (data.length && !await canReadPage(req, data[0], supabaseClient)) {
            return res.status(404).json({ error: "Chapitre non trouvé" });
        }
        return res.json(data.map(({ chapitres, ...page }) => toPageDto(page, { authenticated: Boolean(req.user) })));
    } catch (error) {
        console.error('Erreur liste des pages:', error);
        return res.status(500).json({ error: "Erreur serveur" });
    }
});

router.get('/:id', optionalAuth, validatePageId, async (req, res) => {
    try {
        const page = await findReadablePage(
            req,
            res,
            'id, id_chapitre, numero_page, statut, description, commentaire_moderation, chapitres!inner(numero, tomes!inner(numero, mangas!inner(slug, enabled)))'
        );
        if (page) res.json(toPageDto(page, { authenticated: Boolean(req.user) }));
    } catch (error) {
        console.error('Erreur lecture de la page:', error);
        res.status(500).json({ error: "Erreur serveur" });
    }
});

router.get('/:id/bulles', optionalAuth, validatePageId, async (req, res) => {
    try {
        if (!await findReadablePage(req, res, `id, ${PAGE_VISIBILITY_EMBED}`)) return;

        const query = supabaseClient
            .from('bulles')
            .select('id, x, y, w, h, texte_propose, statut, id_user_createur, order')
            .eq('id_page', req.validated.params.id);
        const { data, error } = await (req.user
            ? query.neq('statut', 'Rejeté')
            : query.eq('statut', VALIDATED_BUBBLE_STATUS));
        if (error) throw error;
        res.json(req.user ? data : data.map(toPublicBubbleDto));
    } catch (error) {
        console.error('Erreur lecture des bulles:', error);
        res.status(500).json({ error: "Erreur fetch bulles" });
    }
});

router.put('/:id/submit-review', requireAuth, validatePageId, async (req, res) => {
    try {
        const { data, error } = await supabaseAdminClient.rpc('submit_page_for_review', {
            p_actor_id: req.user.id,
            p_page_id: req.validated.params.id,
        });
        if (error) throw error;
        return res.json(toPageDto(data, { authenticated: true }));
    } catch (error) {
        const response = mapBubbleMutationError(error, 'Erreur soumission');
        return res.status(response.status).json({ error: response.message });
    }
});

router.put('/:id/status', requireAuth, requireRole(['Admin']), validateRequest({ params: idParamsSchema, body: pageStatusSchema }), async (req, res) => {
    const { statut } = req.validated.body;
    const updatePayload = { statut };
    if (statut !== 'in_progress') updatePayload.commentaire_moderation = null;

    try {
        if (statut === 'completed') {
            const bubbles = await listProposedBubbles({ pageIds: [req.validated.params.id] }, supabaseAdminClient);
            const { failed } = await validateBubbles(
                { bubbles, actorId: req.user.id, comment: 'Validée avec sa page' }, supabaseAdminClient
            );
            if (failed) return res.status(409).json({ error: "Des bulles n'ont pas pu être publiées. La page garde son statut, réessayez." });
        }
        const { data, error } = await supabaseAdminClient
            .from('pages')
            .update(updatePayload)
            .eq('id', req.validated.params.id)
            .select('id, id_chapitre, numero_page, statut, description, commentaire_moderation, chapitres(numero, tomes(numero))')
            .maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ error: "Page non trouvée" });
        return res.json(toPageDto(data, { authenticated: true }));
    } catch (error) {
        console.error('Erreur mise à jour du statut:', error);
        return res.status(500).json({ error: "Erreur mise à jour statut" });
    }
});

router.get('/:id/image', optionalAuth, validatePageId, async (req, res) => {
    const { id } = req.validated.params;
    try {
        const page = await findPageImage(req, res);
        if (!page) return;
        sendPublicImage(res, page, await getPreview(id, page, await getPreviewSource(id)));
    } catch (error) {
        console.error("Erreur service image:", error);
        res.status(500).json({ error: "Erreur lors du traitement de l'image" });
    }
});

router.get('/:id/image/thumbnail', optionalAuth, validatePageId, async (req, res) => {
    const { id } = req.validated.params;
    try {
        const page = await findPageImage(req, res);
        if (!page) return;
        const source = await getPreviewSource(id);
        const width = getThumbnailWidth(req.query.width);
        const key = cacheKey.pageThumbnail({ pageId: id, revision: source.revision, width });
        const thumbnail = await getOrCreateImage(key, async () => {
            const preview = await getPreview(id, page, source);
            return runImageJob(() => thumbnailImage(preview, { width }));
        });
        sendPublicImage(res, page, thumbnail);
    } catch (error) {
        console.error("Erreur thumbnail image:", error);
        res.status(500).json({ error: "Erreur lors du traitement de l'image" });
    }
});

router.get('/:id/image/miniature', optionalAuth, validatePageId, async (req, res) => {
    try {
        const page = await findPageImage(req, res);
        if (!page) return;
        const key = cacheKey.pageMiniature({ pageId: req.validated.params.id, source: page.url_image });
        sendPublicImage(res, page, await getOrCreateImage(key, () => runImageJob(async () => {
            const { buffer } = await readImage(page.url_image);
            requirePageImageContentType(buffer);
            // No client-controlled size: this is the only unblurred public rendition.
            return createPageMiniature(buffer);
        })));
    } catch (error) {
        if (!isUnsupportedPageImageError(error) && !isExpectedPageStorageError(error)) {
            console.error("Erreur miniature image:", error);
        }
        sendPrivateImageError(res, error, "Erreur lors du traitement de la miniature");
    }
});

router.get('/:id/image/original', privateImageHeaders, requireAuth, validatePageId, async (req, res) => {
    try {
        const page = await findPageImage(req, res);
        if (!page) return undefined;

        const { body, contentLength } = await openImage(page.url_image);
        const inspectedImage = await sniffPageImageBody(body);
        res.set('Content-Type', inspectedImage.contentType);
        if (Number.isSafeInteger(contentLength) && contentLength >= 0) {
            res.set('Content-Length', String(contentLength));
        }
        await streamImageBody(inspectedImage.body, res);
        return undefined;
    } catch (error) {
        if (res.headersSent) {
            res.destroy(error);
            return undefined;
        }
        if (!isUnsupportedPageImageError(error) && !isExpectedPageStorageError(error)) {
            console.error("Erreur service image originale:", error);
        }
        return sendPrivateImageError(res, error, "Erreur lors du chargement de l'image");
    }
});

router.get('/:id/image/original/thumbnail', privateImageHeaders, requireAuth, validatePageId, async (req, res) => {
    try {
        const page = await findPageImage(req, res);
        if (!page) return undefined;

        const thumbnailBuffer = await runImageJob(async () => {
            const { buffer } = await readImage(page.url_image);
            requirePageImageContentType(buffer);
            return thumbnailImage(buffer, { width: getThumbnailWidth(req.query.width) });
        });

        res.set('Content-Type', 'image/avif');
        return res.send(thumbnailBuffer);
    } catch (error) {
        if (!isUnsupportedPageImageError(error) && !isExpectedPageStorageError(error)) {
            console.error("Erreur thumbnail image originale:", error);
        }
        return sendPrivateImageError(res, error, "Erreur lors du traitement de l'image");
    }
});

return router;
}

const router = createPageRouter();

module.exports = router;
module.exports.createPageRouter = createPageRouter;
