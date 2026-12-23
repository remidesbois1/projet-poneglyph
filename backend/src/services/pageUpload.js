const crypto = require('node:crypto');
const fs = require('node:fs');
const { HeadObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');

const inputLimits = require('@poneglyph/shared/input-limits.json');
const { inspectImageFile } = require('./chapterImportArchive');
const { requirePageImageContentType } = require('../utils/pageImageMime');
const { createPageStorageRef, r2Client } = require('../utils/pageStorage');

const PAGE_IMAGE_VALIDATION_CODES = new Set([
  'INVALID_IMAGE',
  'UNSUPPORTED_IMAGE',
  'UNSUPPORTED_PAGE_IMAGE',
  'PAGE_IMAGE_TOO_LARGE',
]);

function pageImageTooLargeError(maxBytes) {
  const error = new Error(`L’image de page dépasse la limite de ${maxBytes} octets.`);
  error.code = 'PAGE_IMAGE_TOO_LARGE';
  error.statusCode = 413;
  return error;
}

async function preparePageUpload(filePath, {
  inspect = inspectImageFile,
  readFile = fs.promises.readFile,
  stat = fs.promises.stat,
  maxBytes = inputLimits.pageImageBytes,
} = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > inputLimits.pageImageBytes) {
    throw new TypeError(`maxBytes must be an integer between 1 and ${inputLimits.pageImageBytes}`);
  }
  const fileStats = await stat(filePath);
  if (!Number.isSafeInteger(fileStats?.size) || fileStats.size < 1) {
    const error = new Error('Le fichier image est vide ou sa taille est invalide.');
    error.code = 'INVALID_IMAGE';
    error.statusCode = 415;
    throw error;
  }
  if (fileStats.size > maxBytes) throw pageImageTooLargeError(maxBytes);

  const metadata = await inspect(filePath);
  const buffer = await readFile(filePath);
  if (!Buffer.isBuffer(buffer) || buffer.length > maxBytes) throw pageImageTooLargeError(maxBytes);
  const contentType = requirePageImageContentType(buffer);

  if (metadata.contentType !== contentType) {
    const error = new Error('Le format détecté ne correspond pas aux métadonnées de l’image.');
    error.code = 'UNSUPPORTED_PAGE_IMAGE';
    error.statusCode = 415;
    throw error;
  }

  return { buffer, contentType, metadata };
}

function isExistingObjectError(error) {
  const status = error?.$metadata?.httpStatusCode;
  return error?.name === 'PreconditionFailed' || status === 412 || status === 409;
}

// Writes a page image only when its key is free: an import can never replace the image of another page.
// Sending the same bytes again succeeds, so a client may retry after a lost response.
async function storeNewPageImage({ bucket, key, buffer, contentType, client = r2Client }) {
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: buffer,
      ContentType: contentType,
      CacheControl: 'private, no-store',
      IfNoneMatch: '*',
      Metadata: { sha256 },
    }));
  } catch (error) {
    if (!isExistingObjectError(error)) throw error;
    const existing = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    if (existing.Metadata?.sha256 !== sha256) {
      const conflict = new Error('Une autre image existe déjà à cet emplacement.');
      conflict.code = 'PAGE_KEY_EXISTS';
      conflict.statusCode = 409;
      throw conflict;
    }
  }
  return createPageStorageRef(bucket, key);
}

function isPageImageValidationError(error) {
  return PAGE_IMAGE_VALIDATION_CODES.has(error?.code);
}

module.exports = {
  isPageImageValidationError,
  pageImageTooLargeError,
  preparePageUpload,
  storeNewPageImage,
};
