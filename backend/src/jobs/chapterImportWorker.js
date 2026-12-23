const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  ChapterImportError,
  DEFAULT_LIMITS,
  hashFile,
  inspectChapterArchive,
  inspectImageFile,
  streamArchiveEntryToFile,
} = require('../services/chapterImportArchive');
const { createChapterImportRepository, isMissingChapterImportSchema } = require('../services/chapterImportRepository');
const { createChapterImportStorage } = require('../services/chapterImportStorage');
const { logger } = require('../utils/logger');

const CLEANUP_INTERVAL_MS = 60_000;
const MAX_IDLE_DELAY_MS = 15_000;
const MISSING_SCHEMA_DELAY_MS = 60_000;
const LEASE_LOST = '55000';

class ImportInterruptedError extends Error {
  constructor() {
    super('The worker is stopping.');
    this.name = 'ImportInterruptedError';
  }
}

async function removeTemporaryPath(target, { recursive = false } = {}) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await fs.promises.rm(target, { recursive, force: true });
      return;
    } catch (error) {
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error?.code) || attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}

function normalizeFailure(error) {
  if (error instanceof ChapterImportError) {
    return { code: error.code, message: error.message, retryable: error.retryable };
  }
  const code = String(error?.code || error?.name || 'IMPORT_ERROR').slice(0, 100);
  const permanentDatabaseCodes = new Set(['22000', '22023', '23505', '23514', '42501', '55000']);
  return {
    code,
    // Shown to the admin: the technical message only goes to the logs.
    message: 'Une erreur technique a interrompu l’import.',
    retryable: !permanentDatabaseCodes.has(code),
  };
}

function restoreCheckpoint(job, limits) {
  if (!Array.isArray(job.manifest)) return [];
  if (job.manifest.length > Number(job.total_pages)) {
    throw new ChapterImportError('INVALID_IMPORT_CHECKPOINT', 'La progression enregistrée dépasse le nombre de pages attendu.');
  }

  const prefix = `r2://${job.archive_bucket}/_chapter-imports/${job.id}/pages/`;
  let expandedBytes = 0;
  const manifest = job.manifest.map((page, index) => {
    const byteSize = Number(page?.byte_size);
    if (
      Number(page?.numero_page) !== index + 1
      || typeof page?.url_image !== 'string'
      || !page.url_image.startsWith(prefix)
      || !/^[0-9a-f]{64}$/.test(page?.sha256 || '')
      || !Number.isSafeInteger(byteSize)
      || byteSize < 1
      || byteSize > limits.entryBytes
    ) {
      throw new ChapterImportError('INVALID_IMPORT_CHECKPOINT', 'La progression enregistrée est incohérente.');
    }
    expandedBytes += byteSize;
    return { ...page, byte_size: byteSize };
  });
  if (expandedBytes > limits.expandedBytes) {
    throw new ChapterImportError('ARCHIVE_EXPANDED_TOO_LARGE', 'La progression dépasse la taille extraite autorisée.');
  }
  return manifest;
}

async function processChapterImportJob(job, {
  repository,
  storage,
  workerId,
  leaseSeconds = 120,
  limits = DEFAULT_LIMITS,
  signal,
} = {}) {
  const tempDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'poneglyph-chapter-import-'));
  const archivePath = path.join(tempDirectory, 'source.cbz');
  let leaseError = null;
  const heartbeat = setInterval(() => {
    repository.heartbeat(job.id, workerId, leaseSeconds).catch((error) => {
      // Only the database can say that the lease is lost. A missed beat is repaired by the next one.
      if (error?.code === LEASE_LOST) leaseError = error;
      else logger.warn('chapter_import_heartbeat_missed', { job_id: job.id, error_code: error?.code || error?.name });
    });
  }, Math.max(10_000, Math.floor((leaseSeconds * 1000) / 3)));
  heartbeat.unref?.();
  const assertCanContinue = () => {
    if (leaseError) throw leaseError;
    if (signal?.aborted) throw new ImportInterruptedError();
  };

  try {
    const manifest = restoreCheckpoint(job, limits);
    await storage.downloadSource(job, archivePath);
    const archiveHash = await hashFile(archivePath);
    if (archiveHash !== job.archive_sha256) {
      throw new ChapterImportError('SOURCE_HASH_MISMATCH', 'L’archive stockée ne correspond pas au fichier reçu.');
    }

    const archive = await inspectChapterArchive(archivePath, { limits });
    assertCanContinue();
    if (archive.totalEntries !== job.total_entries || archive.totalPages !== job.total_pages) {
      throw new ChapterImportError('ARCHIVE_MANIFEST_MISMATCH', 'Le contenu de l’archive a changé depuis sa réception.');
    }

    let expandedImageBytes = manifest.reduce((total, page) => total + page.byte_size, 0);
    for (let index = manifest.length; index < archive.imageEntries.length; index += 1) {
      assertCanContinue();
      const pageNumber = index + 1;
      const extractedPath = path.join(tempDirectory, `page-${String(pageNumber).padStart(6, '0')}.bin`);
      const extracted = await streamArchiveEntryToFile(archive.imageEntries[index].entry, extractedPath, {
        maxBytes: limits.entryBytes,
      });
      expandedImageBytes += extracted.bytes;
      if (expandedImageBytes > limits.expandedBytes) {
        throw new ChapterImportError('ARCHIVE_EXPANDED_TOO_LARGE', 'La taille réellement extraite dépasse la limite autorisée.');
      }

      const image = await inspectImageFile(extractedPath, { maxPixels: limits.imagePixels });
      const uploaded = await storage.uploadPage(extractedPath, job, pageNumber, image, extracted.sha256);
      manifest.push({
        numero_page: pageNumber,
        url_image: uploaded.storageRef,
        sha256: extracted.sha256,
        width: image.width,
        height: image.height,
        content_type: image.contentType,
        byte_size: extracted.bytes,
      });
      await repository.updateProgress(job.id, workerId, manifest, leaseSeconds);
      await removeTemporaryPath(extractedPath);
    }

    const completed = await repository.finalize(job.id, workerId, manifest);
    try {
      await storage.deleteSource(job);
      await repository.markSourceDeleted(job.id);
    } catch (cleanupError) {
      logCleanupDeferred(job.id, cleanupError);
    }
    return completed;
  } finally {
    clearInterval(heartbeat);
    await removeTemporaryPath(tempDirectory, { recursive: true });
  }
}

function logCleanupDeferred(jobId, error) {
  logger.warn('chapter_import_cleanup_deferred', { job_id: jobId, error_code: error?.code || error?.name });
}

function createChapterImportWorker({
  repository = createChapterImportRepository(),
  storage = createChapterImportStorage(),
  workerId = `${os.hostname()}:${process.pid}:${crypto.randomUUID()}`,
  leaseSeconds = 120,
  limits = DEFAULT_LIMITS,
  cleanupIntervalMs = CLEANUP_INTERVAL_MS,
  signal,
} = {}) {
  let nextCleanupAt = 0;

  async function cleanUp(job, remove) {
    try {
      await remove(job);
      await repository.markSourceDeleted(job.id);
    } catch (error) {
      logCleanupDeferred(job.id, error);
    }
  }

  async function cleanupFinishedJobs() {
    await repository.reapStale(25);
    const jobs = await repository.listCleanupJobs(5);
    for (const job of jobs) {
      await cleanUp(job, job.status === 'completed' ? storage.deleteSource : storage.deleteImportPrefix);
    }
  }

  async function handleFailure(job, error) {
    if (error instanceof ImportInterruptedError) {
      await repository.release(job, workerId);
      return null;
    }

    const failure = normalizeFailure(error);
    logger.error('chapter_import_failed', { job_id: job.id, error_code: failure.code, error_message: error?.message, retryable: failure.retryable });
    if (failure.retryable || failure.code === LEASE_LOST) {
      // The finalization may have been committed although its response was lost, and an admin may have
      // cancelled the job. When the status cannot be read, the failure path below stays authoritative.
      const current = await repository.get(job.id, job.created_by).catch(() => null);
      if (current?.status === 'completed') {
        await cleanUp(job, storage.deleteSource);
        return current;
      }
      if (current?.status === 'cancelled') {
        // The periodic cleanup may have run before the last page was uploaded.
        await cleanUp(job, storage.deleteImportPrefix);
        return current;
      }
      // Another worker owns the job now.
      if (failure.code === LEASE_LOST) return current;
    }

    const failedJob = await repository.fail(job.id, workerId, failure);
    if (failedJob?.status === 'failed') await cleanUp(job, storage.deleteImportPrefix);
    return failedJob;
  }

  async function runOnce() {
    if (Date.now() >= nextCleanupAt) {
      await cleanupFinishedJobs();
      nextCleanupAt = Date.now() + cleanupIntervalMs;
    }
    const job = await repository.claim(workerId, leaseSeconds);
    if (!job) return null;

    try {
      return await processChapterImportJob(job, { repository, storage, workerId, leaseSeconds, limits, signal });
    } catch (error) {
      return handleFailure(job, error);
    }
  }

  return { cleanupFinishedJobs, runOnce, workerId };
}

let activeWorker = null;

// Called when this process queues an import, so that it does not wait for the next idle poll.
function wakeChapterImportWorker() {
  activeWorker?.wake();
}

function startChapterImportWorker({ pollIntervalMs = 2_000, ...options } = {}) {
  const controller = new AbortController();
  const worker = createChapterImportWorker({ ...options, signal: controller.signal });
  const basePollMs = Math.max(1_000, pollIntervalMs);
  let idleDelayMs = basePollMs;
  let missingSchemaReported = false;
  let timer = null;
  let current = null;

  // Returns the delay before the next poll.
  async function poll() {
    try {
      const job = await worker.runOnce();
      missingSchemaReported = false;
      idleDelayMs = job ? basePollMs : Math.min(idleDelayMs * 2, MAX_IDLE_DELAY_MS);
      return job ? 0 : idleDelayMs;
    } catch (error) {
      if (isMissingChapterImportSchema(error)) {
        if (!missingSchemaReported) {
          logger.warn('chapter_import_schema_missing', { migration: '2026-08-01_add_resumable_chapter_imports.sql', error_code: error.code });
          missingSchemaReported = true;
        }
        return MISSING_SCHEMA_DELAY_MS;
      }
      logger.error('chapter_import_poll_failed', { error_code: error?.code || error?.name });
      idleDelayMs = Math.min(idleDelayMs * 2, MAX_IDLE_DELAY_MS);
      return idleDelayMs;
    }
  }

  function schedule(delayMs) {
    if (controller.signal.aborted) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      current = poll().then((nextDelayMs) => {
        current = null;
        schedule(nextDelayMs);
      });
    }, delayMs);
    timer.unref?.();
  }

  const handle = {
    ...worker,
    wake() {
      idleDelayMs = basePollMs;
      if (!current) schedule(0);
    },
    // Resolves once the current job has stopped between two pages and its lease is released.
    async stop() {
      controller.abort();
      clearTimeout(timer);
      if (activeWorker === handle) activeWorker = null;
      await current;
    },
  };
  activeWorker = handle;
  schedule(0);
  return handle;
}

module.exports = {
  createChapterImportWorker,
  normalizeFailure,
  processChapterImportJob,
  removeTemporaryPath,
  restoreCheckpoint,
  startChapterImportWorker,
  wakeChapterImportWorker,
};
