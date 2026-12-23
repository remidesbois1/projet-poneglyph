const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const multer = require('multer');
const inputLimits = require('@poneglyph/shared/input-limits.json');

const UPLOAD_DIR = path.join(os.tmpdir(), 'poneglyph-uploads');

function createTemporaryStorage() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  return multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, _file, callback) => callback(null, crypto.randomUUID()),
  });
}

function createImageUploadMiddleware({ storage = createTemporaryStorage(), fileField, fields, maxBytes, tooLargeMessage }) {
  const imageUpload = multer({
    storage,
    limits: {
      fileSize: maxBytes,
      files: 1,
      fields,
      // Busboy emits partsLimit as soon as this count is reached.
      parts: fields + 2,
      fieldNameSize: 100,
      fieldSize: 2048,
    },
  });

  return function uploadSingleImage(req, res, next) {
    imageUpload.single(fileField)(req, res, (error) => {
      if (!error) return next();
      if (error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: tooLargeMessage });
      }
      if (String(error.code || '').startsWith('LIMIT_')) {
        return res.status(400).json({ error: 'Le formulaire d’envoi de l’image est invalide.' });
      }
      return next(error);
    });
  };
}

// Parts: `file`, `key` and the optional `import_id`.
function createPageUploadMiddleware(storage) {
  return createImageUploadMiddleware({
    storage,
    fileField: 'file',
    fields: 2,
    maxBytes: inputLimits.pageImageBytes,
    tooLargeMessage: 'L’image de page dépasse la taille maximale autorisée.',
  });
}

function removeUpload(file) {
  return file?.path ? fs.promises.rm(file.path, { force: true }).catch(() => {}) : undefined;
}

module.exports = { createImageUploadMiddleware, createPageUploadMiddleware, removeUpload };
