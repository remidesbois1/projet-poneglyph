const { iterateById } = require('../utils/keysetPagination');
const { logger } = require('../utils/logger');
const { parsePageStorageRef } = require('../utils/pageStorage');
const { VALIDATED_BUBBLE_STATUS } = require('../utils/publicMedia');

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
// The logger keeps at most 25 items per array.
const LOGGED_KEYS_PER_LINE = 25;

const CATALOG_KINDS = {
  tome: { table: 'tomes', columns: 'id, numero, titre', chapterColumn: 'id_tome', label: 'Tome', pronoun: 'Le tome' },
  chapter: { table: 'chapitres', columns: 'id, numero, titre, id_tome', chapterColumn: 'id', label: 'Chapitre', pronoun: 'Le chapitre' },
};

class CatalogError extends Error {
  constructor(statusCode, code, message, details = {}) {
    super(message);
    this.name = 'CatalogError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

const notFound = (kind) => new CatalogError(404, 'NOT_FOUND', `${CATALOG_KINDS[kind].label} introuvable.`);

async function updateCatalogItem(db, { kind, id, changes, actorId }) {
  const { table, columns, pronoun } = CATALOG_KINDS[kind];
  const { data, error } = await db.from(table).update(changes).eq('id', id).select(columns).maybeSingle();
  if (error?.code === UNIQUE_VIOLATION) {
    throw new CatalogError(409, 'NUMBER_CONFLICT', `${pronoun} ${changes.numero} existe déjà.`);
  }
  if (error) throw error;
  if (!data) throw notFound(kind);
  logger.info('catalog_item_updated', { actor_id: actorId, kind, id, changes });
  return data;
}

async function countBubbles(db, kind, id, status) {
  let query = db.from('bulles')
    .select('id, pages!inner(chapitres!inner(id))', { count: 'exact', head: true })
    .eq(`pages.chapitres.${CATALOG_KINDS[kind].chapterColumn}`, id);
  if (status) query = query.eq('statut', status);
  const { count, error } = await query;
  if (error) throw error;
  return count || 0;
}

async function countOcrBatches(db, kind, id) {
  const { count, error } = await db.from('ocr_batch_jobs')
    .select('id, chapitres!inner(id)', { count: 'exact', head: true })
    .eq(`chapitres.${CATALOG_KINDS[kind].chapterColumn}`, id);
  if (error) throw error;
  return count || 0;
}

function toStorageKey(reference) {
  try {
    return parsePageStorageRef(reference).key;
  } catch {
    return reference;
  }
}

// Deletes a tome or a chapter with its pages, bubbles and OCR batches (foreign keys cascade in one statement).
// Before 2026-12-23_04_integrity.sql any OCR batch blocks the deletion. After it, only a batch in progress does.
// The images stay in R2: their keys are returned and logged so that they can be checked, then purged.
async function deleteCatalogItem(db, { kind, id, force = false, actorId }) {
  const { table, columns, chapterColumn, pronoun } = CATALOG_KINDS[kind];
  const { data: item, error: readError } = await db.from(table).select(columns).eq('id', id).maybeSingle();
  if (readError) throw readError;
  if (!item) throw notFound(kind);

  const validatedBubbles = await countBubbles(db, kind, id, VALIDATED_BUBBLE_STATUS);
  if (validatedBubbles > 0 && !force) {
    throw new CatalogError(
      409,
      'HAS_VALIDATED_BUBBLES',
      `${pronoun} ${item.numero} contient ${validatedBubbles} bulle(s) validée(s). Confirmez pour tout supprimer.`,
      { validatedBubbles }
    );
  }
  const deletedBubbles = await countBubbles(db, kind, id);
  const deletedOcrBatches = await countOcrBatches(db, kind, id);
  const orphanKeys = [];
  let deletedPages = 0;
  for await (const page of iterateById(() => db.from('pages')
    .select('id, url_image, chapitres!inner(id)')
    .eq(`chapitres.${chapterColumn}`, id))) {
    deletedPages += 1;
    if (page.url_image) orphanKeys.push(toStorageKey(page.url_image));
  }

  const { data: deleted, error } = await db.from(table).delete().eq('id', id).select('id').maybeSingle();
  if (error?.code === FOREIGN_KEY_VIOLATION) {
    throw new CatalogError(409, 'IN_USE', `${pronoun} ${item.numero} est utilisé par un lot OCR. Si ce lot est en cours, fermez-le et réessayez dans deux minutes.`);
  }
  if (error) throw error;
  if (!deleted) throw notFound(kind);

  logger.info('catalog_item_deleted', {
    actor_id: actorId,
    kind,
    item,
    force,
    deleted_pages: deletedPages,
    deleted_bubbles: deletedBubbles,
    validated_bubbles: validatedBubbles,
    deleted_ocr_batches: deletedOcrBatches,
  });
  for (let start = 0; start < orphanKeys.length; start += LOGGED_KEYS_PER_LINE) {
    logger.info('catalog_orphan_objects', { kind, id, keys: orphanKeys.slice(start, start + LOGGED_KEYS_PER_LINE) });
  }
  return { deletedPages, deletedBubbles, deletedOcrBatches, orphanKeys };
}

const chapterExists = (numero) => ({ numero, error: `Le chapitre ${numero} existe déjà.`, code: 'CHAPTER_EXISTS' });

async function createChapterWithPages(db, tomeId, { numero, titre, pages }) {
  const created = await db.from('chapitres').insert({ id_tome: tomeId, numero, titre }).select('id').single();
  let chapterId = created.data?.id;
  let resumed = false;

  if (created.error?.code === UNIQUE_VIOLATION) {
    const { data: existing, error } = await db.from('chapitres')
      .select('id, pages(count)').eq('id_tome', tomeId).eq('numero', numero).maybeSingle();
    if (error) throw error;
    if (!existing || existing.pages?.[0]?.count !== 0) return chapterExists(numero);
    // An interrupted import left this chapter empty: finish it instead of refusing it forever.
    const { error: titleError } = await db.from('chapitres').update({ titre }).eq('id', existing.id);
    if (titleError) throw titleError;
    chapterId = existing.id;
    resumed = true;
  } else if (created.error) {
    throw created.error;
  }

  const { error: pagesError } = await db.from('pages').insert(pages.map((page) => ({
    id_chapitre: chapterId,
    numero_page: page.numero_page,
    url_image: page.url_image,
    statut: 'not_started',
  })));
  // Another request filled the chapter first. Its pages must not be rolled back.
  if (pagesError?.code === UNIQUE_VIOLATION) return chapterExists(numero);
  if (pagesError) {
    if (!resumed) {
      const { error: rollbackError } = await db.from('chapitres').delete().eq('id', chapterId);
      if (rollbackError) logger.error('chapter_rollback_failed', { chapter_id: chapterId, error_code: rollbackError.code });
    }
    throw pagesError;
  }
  return { numero, id: chapterId, pages: pages.length, ...(resumed ? { resumed } : {}) };
}

// PostgREST offers no transaction across chapters: each chapter is all or nothing, and the results
// already obtained come back with the error so that the same request can be sent again.
async function createTomeChapters(db, { tomeId, chapters, actorId }) {
  const { data: tome, error: tomeError } = await db.from('tomes').select('id').eq('id', tomeId).maybeSingle();
  if (tomeError) throw tomeError;
  if (!tome) throw notFound('tome');

  const results = [];
  for (const chapter of chapters) {
    try {
      results.push(await createChapterWithPages(db, tomeId, chapter));
    } catch (error) {
      logger.error('chapter_creation_failed', { tome_id: tomeId, numero: chapter.numero, error_code: error?.code || error?.name });
      results.push({ numero: chapter.numero, error: `Le chapitre ${chapter.numero} n’a pas pu être créé.`, code: 'CREATION_FAILED' });
      throw new CatalogError(500, 'BATCH_INTERRUPTED', `L’import s’est arrêté au chapitre ${chapter.numero}. Relancez-le pour créer les chapitres manquants.`, { results });
    }
  }
  logger.info('tome_chapters_created', { actor_id: actorId, tome_id: tomeId, created: results.filter((result) => result.id).length });
  return results;
}

module.exports = { CatalogError, createTomeChapters, deleteCatalogItem, updateCatalogItem };
