const crypto = require('node:crypto');
const express = require('express');
const { supabaseAdmin } = require('../config/supabaseClient');
const { createTomeChapters, deleteCatalogItem, updateCatalogItem } = require('../services/catalogAdmin');
const { isPageImageValidationError, preparePageUpload, storeNewPageImage } = require('../services/pageUpload');
const { getPrivatePagesBucketName, normalizePageStorageKey, parsePageStorageRef } = require('../utils/pageStorage');
const { getPageImagePath } = require('../utils/publicMedia');
const {
  batchPagesSchema,
  catalogDeleteQuerySchema,
  catalogPatchSchema,
  pageUploadBodySchema,
  tomeCreateSchema,
} = require('../validation/adminSchemas');
const { chapterUploadBodySchema, idParamsSchema, mangaQuerySchema, requiredMangaQuerySchema, validateRequest } = require('../validation/requestSchemas');
const { adminOnly, adminRoute, staffOnly } = require('./adminRouteHelpers');
const { chapterArchiveUploadMiddleware, createChapterImportHandlers } = require('./chapterImportRoutes');
const { createPageUploadMiddleware, removeUpload } = require('./pageUploadMiddleware');

const router = express.Router();
const chapterImportHandlers = createChapterImportHandlers();
const uploadSinglePage = createPageUploadMiddleware();
const discardUpload = { onInvalid: (req) => removeUpload(req.file) };

router.get('/mangas/all', adminOnly, adminRoute('admin_mangas_read_failed', 'Erreur lors de la récupération des mangas.', async (req, res) => {
  const { data, error } = await supabaseAdmin.from('mangas').select('*').order('titre');
  if (error) throw error;
  res.json(data);
}));

router.patch('/mangas/:id/toggle', adminOnly, validateRequest({ params: idParamsSchema }), adminRoute('admin_manga_toggle_failed', 'Erreur lors de la mise à jour du manga.', async (req, res) => {
  const { id } = req.validated.params;
  const { data: manga, error: readError } = await supabaseAdmin.from('mangas').select('enabled').eq('id', id).maybeSingle();
  if (readError) throw readError;
  if (!manga) return res.status(404).json({ error: 'Manga introuvable.' });

  const { data, error } = await supabaseAdmin.from('mangas').update({ enabled: !manga.enabled }).eq('id', id).select().single();
  if (error) throw error;
  return res.json(data);
}));

router.post('/tomes', adminOnly, validateRequest({ body: tomeCreateSchema, query: requiredMangaQuerySchema }), adminRoute('admin_tome_create_failed', 'Erreur lors de la création du tome.', async (req, res) => {
  const { body: { numero, titre }, query: { manga } } = req.validated;
  const { data: mangaData, error: mangaError } = await supabaseAdmin.from('mangas').select('id').eq('slug', manga).maybeSingle();
  if (mangaError) throw mangaError;
  if (!mangaData) return res.status(404).json({ error: 'Manga introuvable.' });

  const { data, error } = await supabaseAdmin
    .from('tomes')
    .insert({ numero, titre, manga_id: mangaData.id })
    .select()
    .single();
  if (error?.code === '23505') return res.status(409).json({ error: `Le tome ${numero} existe déjà pour ce manga.` });
  if (error) throw error;
  return res.status(201).json(data);
}));

for (const [path, kind] of [['/tomes/:id', 'tome'], ['/chapitres/:id', 'chapter']]) {
  router.patch(path, adminOnly, validateRequest({ params: idParamsSchema, body: catalogPatchSchema }), adminRoute('admin_catalog_update_failed', 'Erreur lors de la modification.', async (req, res) => {
    res.json(await updateCatalogItem(supabaseAdmin, {
      kind, id: req.validated.params.id, changes: req.validated.body, actorId: req.user.id,
    }));
  }));

  router.delete(path, adminOnly, validateRequest({ params: idParamsSchema, query: catalogDeleteQuerySchema }), adminRoute('admin_catalog_delete_failed', 'Erreur lors de la suppression.', async (req, res) => {
    res.json(await deleteCatalogItem(supabaseAdmin, {
      kind, id: req.validated.params.id, force: req.validated.query.force, actorId: req.user.id,
    }));
  }));
}

router.post(
  '/chapitres/upload',
  adminOnly,
  chapterArchiveUploadMiddleware,
  validateRequest({ body: chapterUploadBodySchema }, discardUpload),
  chapterImportHandlers.create
);
router.get('/chapter-imports/:id', adminOnly, chapterImportHandlers.get);
router.post('/chapter-imports/:id/cancel', adminOnly, chapterImportHandlers.cancel);

router.get('/hierarchy', staffOnly, validateRequest({ query: mangaQuerySchema }), adminRoute('admin_hierarchy_read_failed', 'Erreur lors de la récupération des données.', async (req, res) => {
  const { manga } = req.validated.query;
  let query = supabaseAdmin
    .from('tomes')
    .select(`
      id, numero, titre,
      mangas!inner(slug),
      chapitres (
        id, numero, titre,
        pages ( id, numero_page, statut, bulles ( count ) )
      )
    `)
    .order('numero', { ascending: true })
    .order('numero', { referencedTable: 'chapitres', ascending: true })
    .order('numero_page', { referencedTable: 'chapitres.pages', ascending: true });
  if (manga) query = query.eq('mangas.slug', manga);

  const { data, error } = await query;
  if (error) throw error;
  for (const tome of data) {
    for (const chapter of tome.chapitres) {
      for (const page of chapter.pages) page.url_image = getPageImagePath(page.id);
    }
  }
  res.json(data);
}));

router.get('/pages/:id/bulles', staffOnly, validateRequest({ params: idParamsSchema }), adminRoute('admin_page_bubbles_read_failed', 'Erreur lors de la récupération des bulles.', async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from('bulles')
    .select('id, x, y, w, h, texte_propose, statut, id_user_createur, order')
    .eq('id_page', req.validated.params.id)
    .order('order', { ascending: true });
  if (error) throw error;
  res.json(data);
}));

// The client names the page inside its import, and the server puts it under a prefix unique to that import.
router.post('/upload/page', adminOnly, uploadSinglePage, validateRequest({ body: pageUploadBodySchema }, discardUpload), adminRoute('admin_page_upload_failed', 'Erreur lors de l’envoi de la page vers le stockage.', async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Le fichier de la page est requis.' });
  const { key, import_id: importId = crypto.randomUUID() } = req.validated.body;
  try {
    const storageKey = normalizePageStorageKey(`_tome-imports/${importId}/${key}`);
    const { buffer, contentType } = await preparePageUpload(req.file.path);
    return res.json({ url: await storeNewPageImage({ bucket: getPrivatePagesBucketName(), key: storageKey, buffer, contentType }) });
  } catch (error) {
    if (error?.code === 'INVALID_PAGE_KEY') {
      return res.status(400).json({ error: 'La clé de stockage de la page est invalide.' });
    }
    if (error?.code === 'PAGE_KEY_EXISTS') {
      return res.status(409).json({ code: error.code, error: error.message });
    }
    if (error?.code === 'PAGE_IMAGE_TOO_LARGE') {
      return res.status(413).json({ error: 'L’image de page dépasse la taille maximale autorisée.' });
    }
    if (isPageImageValidationError(error)) {
      return res.status(415).json({ error: 'Le fichier doit être une image JPEG, PNG, WebP ou AVIF valide.' });
    }
    throw error;
  } finally {
    await removeUpload(req.file);
  }
}));

function isPrivatePageReference(reference) {
  try {
    parsePageStorageRef(reference, { allowedBuckets: [getPrivatePagesBucketName()], legacyPublicUrl: null });
    return true;
  } catch {
    return false;
  }
}

router.post('/tomes/batch-pages', adminOnly, validateRequest({ body: batchPagesSchema }), adminRoute('admin_batch_pages_failed', 'Erreur lors de la création des chapitres.', async (req, res) => {
  const { tome_id: tomeId, chapters } = req.validated.body;
  if (!chapters.every((chapter) => chapter.pages.every((page) => isPrivatePageReference(page.url_image)))) {
    return res.status(400).json({ error: 'Une image ne vient pas du stockage privé des pages.' });
  }
  const results = await createTomeChapters(supabaseAdmin, { tomeId, chapters, actorId: req.user.id });
  const created = results.filter((result) => result.id).length;
  if (created === 0) {
    return res.status(409).json({ code: 'CHAPTERS_EXIST', error: 'Aucun chapitre créé : ils existent déjà tous.', results });
  }
  const refused = results.length - created;
  return res.status(201).json({
    message: `${created} chapitre(s) créé(s)${refused ? `, ${refused} déjà présent(s)` : ''}.`,
    results,
  });
}));

module.exports = router;
