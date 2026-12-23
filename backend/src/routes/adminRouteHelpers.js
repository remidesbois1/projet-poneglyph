const { authMiddleware, roleCheck } = require('../middleware/auth');
const { CatalogError } = require('../services/catalogAdmin');
const { logger } = require('../utils/logger');

const adminOnly = [authMiddleware, roleCheck(['Admin'])];
const staffOnly = [authMiddleware, roleCheck(['Admin', 'Modo'])];

// Wraps a handler: expected errors keep their status, anything else is logged and answers `message`.
function adminRoute(event, message, handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof CatalogError) {
        res.status(error.statusCode).json({ code: error.code, error: error.message, ...error.details });
        return;
      }
      logger.error(event, { error_code: error?.code || error?.name, error_message: error?.message });
      res.status(500).json({ error: message });
    }
  };
}

module.exports = { adminOnly, adminRoute, staffOnly };
