const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const multer = require('multer');

const inputLimits = require('@poneglyph/shared/input-limits.json');
const { ChapterImportError, hashFile, inspectChapterArchive } = require('../services/chapterImportArchive');
const { createChapterImportRepository, isMissingChapterImportSchema } = require('../services/chapterImportRepository');
const { createChapterImportStorage } = require('../services/chapterImportStorage');
const { wakeChapterImportWorker } = require('../jobs/chapterImportWorker');
const { logger } = require('../utils/logger');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DERIVED_KEY_PREFIX = 'derived:';
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9._:-]{8,128}$/;
const uploadDirectory = path.join(os.tmpdir(), 'poneglyph-chapter-uploads');
fs.mkdirSync(uploadDirectory, { recursive: true });

const archiveUpload = multer({
  storage: multer.diskStorage({
    destination(req, file, callback) {
      callback(null, uploadDirectory);
    },
    filename(req, file, callback) {
      callback(null, `chapter-${crypto.randomUUID()}.cbz`);
    },
  }),
  limits: {
    fileSize: inputLimits.chapterArchiveBytes,
    files: 1,
    fields: 3,
    parts: 4,
    fieldNameSize: 100,
    fieldSize: 2_000,
  },
  fileFilter(req, file, callback) {
    const extension = path.extname(String(file.originalname || '')).toLowerCase();
    if (extension !== '.cbz' && extension !== '.zip') {
      callback(new ChapterImportError('UNSUPPORTED_ARCHIVE_EXTENSION', 'Seuls les fichiers .cbz et .zip sont acceptés.', {
        statusCode: 415,
      }));
      return;
    }
    callback(null, true);
  },
});

function chapterArchiveUploadMiddleware(req, res, next) {
  archiveUpload.single('cbzFile')(req, res, (error) => {
    if (!error) return next();
    if (req.file?.path) fs.promises.rm(req.file.path, { force: true }).catch(() => {});
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'L’archive dépasse la taille maximale autorisée.' });
    }
    if (error instanceof ChapterImportError) {
      return res.status(error.statusCode).json({ code: error.code, error: error.message });
    }
    if (error instanceof multer.MulterError) {
      return res.status(400).json({ error: 'Le formulaire d’envoi de l’archive est invalide.' });
    }
    return next(error);
  });
}

function buildRequestHash({ tomeId, chapterNumber, chapterTitle, archiveSha256 }) {
  return crypto.createHash('sha256').update(JSON.stringify({
    tomeId,
    chapterNumber,
    chapterTitle: chapterTitle.trim(),
    archiveSha256,
  })).digest('hex');
}

function getIdempotencyKey(req, requestHash) {
  const supplied = req.get('Idempotency-Key');
  if (supplied === undefined) return `${DERIVED_KEY_PREFIX}${requestHash}`;
  if (!IDEMPOTENCY_KEY_PATTERN.test(supplied)) {
    throw new ChapterImportError('INVALID_IDEMPOTENCY_KEY', 'La clé d’idempotence doit contenir 8 à 128 caractères sûrs.', {
      statusCode: 400,
    });
  }
  return supplied;
}

function serializeChapterImportJob(job) {
  if (!job) return null;
  const total = Number(job.total_pages) || 0;
  const processed = Number(job.processed_pages) || 0;
  return {
    id: job.id,
    status: job.status,
    tome_id: job.tome_id,
    chapter_number: job.chapter_number,
    chapter_title: job.chapter_title,
    chapter_id: job.chapter_id,
    progress: {
      processed,
      total,
      percent: total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0,
    },
    attempt_count: job.attempt_count,
    error: job.status === 'failed'
      ? { code: job.error_code || 'IMPORT_FAILED', message: job.error_message || 'Échec de l’import.' }
      : null,
    created_at: job.created_at,
    started_at: job.started_at,
    finished_at: job.finished_at,
  };
}

// Functions of the import schema raise these codes with a French sentence written for the admin.
// Any other database message stays internal.
const RAISED_ERROR_STATUS = { P0002: 404, 22000: 409, 23505: 409, 22023: 422, 55000: 409 };

function mapChapterImportError(error) {
  if (error instanceof ChapterImportError) {
    return { status: error.statusCode, code: error.code, message: error.message };
  }
  if (isMissingChapterImportSchema(error)) {
    return {
      status: 503,
      code: 'CHAPTER_IMPORT_UNAVAILABLE',
      message: 'L’import de chapitres n’est pas encore activé : la mise à jour de la base de données reste à appliquer.',
    };
  }
  if (error?.code === '42501') {
    return { status: 403, code: 'IMPORT_FORBIDDEN', message: 'Seul un administrateur peut importer un chapitre.' };
  }
  const status = RAISED_ERROR_STATUS[error?.code];
  if (status) {
    const isConstraintMessage = /violates|duplicate key/i.test(error.message || '');
    return { status, code: 'IMPORT_REJECTED', message: isConstraintMessage || !error.message ? 'Import refusé : il est en conflit avec les données existantes.' : error.message };
  }
  return { status: 500, code: 'IMPORT_FAILED', message: 'Échec du traitement de l’import.' };
}

function sendImportError(res, error, extra = {}) {
  const { status, ...response } = mapChapterImportError(error);
  if (status === 500) logger.error('chapter_import_request_failed', { error_code: error?.code || error?.name });
  return res.status(status).json({ code: response.code, error: response.message, ...extra });
}

function toJobResponse(job) {
  return {
    job: serializeChapterImportJob(job),
    status_url: `/admin/chapter-imports/${job.id}`,
    poll_after_ms: 1500,
  };
}

function createChapterImportHandlers({
  repository = createChapterImportRepository(),
  storage = createChapterImportStorage(),
  inspectArchive = inspectChapterArchive,
  calculateHash = hashFile,
  wakeWorker = wakeChapterImportWorker,
} = {}) {
  async function receiveArchive(job, filePath, actorId) {
    try {
      await storage.uploadSource(filePath, job);
    } catch (error) {
      await repository.failReception(job.id, actorId).catch((failure) => {
        logger.error('chapter_import_reception_not_closed', { job_id: job.id, error_code: failure?.code || failure?.name });
      });
      throw error;
    }
    const queued = await repository.queue(job.id, actorId);
    wakeWorker();
    return queued;
  }

  async function create(req, res) {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'Un fichier CBZ ou ZIP est requis.' });

    const { tome_id: tomeId, numero: chapterNumber, titre: chapterTitle } = req.validated.body;
    const actorId = req.user.id;
    try {
      const [archive, archiveSha256] = await Promise.all([
        inspectArchive(file.path),
        calculateHash(file.path),
      ]);
      const requestHash = buildRequestHash({ tomeId, chapterNumber, chapterTitle, archiveSha256 });
      const idempotencyKey = getIdempotencyKey(req, requestHash);
      const begin = (key) => repository.begin({
        idempotencyKey: key,
        requestHash,
        actorId,
        tomeId,
        chapterNumber,
        chapterTitle,
        archiveBucket: storage.bucket,
        archiveSha256,
        archiveBytes: archive.archiveBytes,
        totalEntries: archive.totalEntries,
        totalPages: archive.totalPages,
      });

      let job = await begin(idempotencyKey);
      // A key derived from the content would replay the same failed job forever.
      if (idempotencyKey.startsWith(DERIVED_KEY_PREFIX) && ['failed', 'cancelled'].includes(job.status)) {
        job = await begin(`${idempotencyKey}:${crypto.randomUUID()}`);
      }
      if (job.status === 'receiving') job = await receiveArchive(job, file.path, actorId);

      return res.status(job.status === 'completed' ? 200 : 202).json(toJobResponse(job));
    } catch (error) {
      if (error?.code === '23505') {
        // Give the blocking import back so that the interface can offer to cancel it.
        const active = await repository.findActive({ tomeId, chapterNumber, actorId }).catch(() => null);
        if (active) {
          return res.status(409).json({
            code: 'IMPORT_ALREADY_ACTIVE',
            error: 'Un import est déjà actif pour ce chapitre.',
            job: serializeChapterImportJob(active),
          });
        }
      }
      return sendImportError(res, error);
    } finally {
      await fs.promises.rm(file.path, { force: true }).catch(() => {});
    }
  }

  async function get(req, res) {
    if (!UUID_PATTERN.test(req.params.id || '')) {
      return res.status(400).json({ error: 'Identifiant d’import invalide.' });
    }
    try {
      const job = await repository.get(req.params.id, req.user.id);
      if (!job) return res.status(404).json({ error: 'Import introuvable.' });
      return res.json(toJobResponse(job));
    } catch (error) {
      return sendImportError(res, error);
    }
  }

  async function cancel(req, res) {
    if (!UUID_PATTERN.test(req.params.id || '')) {
      return res.status(400).json({ error: 'Identifiant d’import invalide.' });
    }
    try {
      const cancelled = await repository.cancel(req.params.id, req.user.id);
      if (cancelled) {
        logger.info('chapter_import_cancelled', { job_id: cancelled.id, actor_id: req.user.id });
        return res.json({ job: serializeChapterImportJob(cancelled) });
      }
      const job = await repository.get(req.params.id, req.user.id);
      if (!job) return res.status(404).json({ error: 'Import introuvable.' });
      return res.status(409).json({
        code: 'IMPORT_ALREADY_FINISHED',
        error: 'Cet import est déjà terminé.',
        job: serializeChapterImportJob(job),
      });
    } catch (error) {
      return sendImportError(res, error);
    }
  }

  return { cancel, create, get };
}

module.exports = {
  buildRequestHash,
  chapterArchiveUploadMiddleware,
  createChapterImportHandlers,
  getIdempotencyKey,
  mapChapterImportError,
  serializeChapterImportJob,
};
