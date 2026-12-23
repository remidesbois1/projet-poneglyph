const { DeleteObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const express = require('express');
const { supabaseAdmin } = require('../config/supabaseClient');
const { isPageImageValidationError, preparePageUpload } = require('../services/pageUpload');
const { logger } = require('../utils/logger');
const { r2Client } = require('../utils/pageStorage');
const { coverBodySchema } = require('../validation/adminSchemas');
const { requiredMangaQuerySchema, validateRequest } = require('../validation/requestSchemas');
const { adminOnly, adminRoute } = require('./adminRouteHelpers');
const { createImageUploadMiddleware, removeUpload } = require('./pageUploadMiddleware');

const COVER_MAX_BYTES = 10 * 1024 * 1024;
const COVER_TOO_LARGE = 'La couverture dépasse la taille maximale de 10 Mo.';
const COVER_TABLES = { manga: 'mangas', tome: 'tomes' };

const router = express.Router();
const uploadCover = createImageUploadMiddleware({
  fileField: 'cover',
  fields: 2,
  maxBytes: COVER_MAX_BYTES,
  tooLargeMessage: COVER_TOO_LARGE,
});

router.get('/covers', adminOnly, validateRequest({ query: requiredMangaQuerySchema }), adminRoute('admin_covers_read_failed', 'Erreur lors de la récupération des couvertures.', async (req, res) => {
  const { manga: slug } = req.validated.query;
  const { data: manga, error: mangaError } = await supabaseAdmin
    .from('mangas')
    .select('id, titre, cover_url')
    .eq('slug', slug)
    .maybeSingle();
  if (mangaError) throw mangaError;
  if (!manga) return res.status(404).json({ error: 'Manga introuvable.' });

  const { data: tomes, error } = await supabaseAdmin
    .from('tomes')
    .select('id, numero, titre, cover_url')
    .eq('manga_id', manga.id)
    .order('numero', { ascending: true });
  if (error) throw error;
  return res.json({ manga, tomes });
}));

router.post('/covers', adminOnly, uploadCover, validateRequest(
  { body: coverBodySchema },
  { onInvalid: (req) => removeUpload(req.file) }
), adminRoute('admin_cover_upload_failed', 'Erreur lors de l’envoi de la couverture.', async (req, res) => {
  const { type, id } = req.validated.body;
  if (!req.file) return res.status(400).json({ error: 'Le fichier de la couverture est requis.' });
  const table = COVER_TABLES[type];
  try {
    // The format comes from the bytes. The bucket is served on the site's own origin, so a file
    // name must never decide the content type.
    const { buffer, contentType, metadata } = await preparePageUpload(req.file.path, { maxBytes: COVER_MAX_BYTES });
    const { data: target, error: readError } = await supabaseAdmin.from(table).select('cover_url').eq('id', id).maybeSingle();
    if (readError) throw readError;
    if (!target) return res.status(404).json({ error: type === 'tome' ? 'Tome introuvable.' : 'Manga introuvable.' });

    const object = { Bucket: process.env.R2_BUCKET_NAME, Key: `covers/${type}-${id}-${Date.now()}.${metadata.extension}` };
    await r2Client.send(new PutObjectCommand({
      ...object,
      Body: buffer,
      ContentType: contentType,
      CacheControl: 'public, max-age=31536000',
    }));

    const url = `${process.env.R2_PUBLIC_URL}/${object.Key}`;
    const { error } = await supabaseAdmin.from(table).update({ cover_url: url }).eq('id', id);
    if (error) {
      await r2Client.send(new DeleteObjectCommand(object)).catch(() => {
        logger.warn('cover_orphan_object', { key: object.Key });
      });
      throw error;
    }
    // Cached pages may still show the previous file, so it is reported and not deleted.
    logger.info('cover_replaced', { actor_id: req.user.id, type, id, key: object.Key, orphan: target.cover_url });
    return res.json({ url });
  } catch (error) {
    if (error?.code === 'PAGE_IMAGE_TOO_LARGE') return res.status(413).json({ error: COVER_TOO_LARGE });
    if (isPageImageValidationError(error)) {
      return res.status(415).json({ error: 'La couverture doit être une image JPEG, PNG, WebP ou AVIF valide.' });
    }
    throw error;
  } finally {
    await removeUpload(req.file);
  }
}));

module.exports = router;
