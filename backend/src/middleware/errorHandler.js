const { logger } = require('../utils/logger');
const { safeRequestPath } = require('./requestLogger');

const CLIENT_ERRORS = {
  400: { code: 'BAD_REQUEST', error: 'Requête invalide.' },
  413: { code: 'PAYLOAD_TOO_LARGE', error: 'Le contenu envoyé dépasse la taille maximale autorisée.' },
  415: { code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Format de contenu non pris en charge.' },
};
const INVALID_JSON = { code: 'INVALID_JSON', error: 'Le corps de la requête n’est pas un JSON valide.' };
const INTERNAL_ERROR = { code: 'INTERNAL_ERROR', error: 'Erreur interne du serveur.' };

function describeError(error) {
  if (error?.type === 'entity.parse.failed') return { status: 400, body: INVALID_JSON };
  // Multer errors carry a code but no status.
  const status = error?.name === 'MulterError'
    ? (error.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
    : error?.status ?? error?.statusCode;
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return { status, body: CLIENT_ERRORS[status] || CLIENT_ERRORS[400] };
  }
  return { status: 500, body: INTERNAL_ERROR };
}

function notFoundHandler(req, res) {
  res.status(404).json({ code: 'NOT_FOUND', error: 'Ressource introuvable.' });
}

function errorHandler(error, req, res, next) {
  const { status, body } = describeError(error);
  logger[status >= 500 ? 'error' : 'warn']('http_request_failed', {
    request_id: req.id,
    method: req.method,
    path: safeRequestPath(req),
    status,
    error,
  });
  // The response has started: only Express can still close the connection.
  if (res.headersSent) return next(error);
  res.status(status).json({ ...body, request_id: req.id });
}

module.exports = { errorHandler, notFoundHandler };
