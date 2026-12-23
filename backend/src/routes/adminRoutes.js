const express = require('express');

const router = express.Router();

// Each router protects its own routes: a few of them are public (AI models and prompts).
router.use(require('./adminCatalogRoutes'));
router.use(require('./adminCoverRoutes'));
router.use(require('./adminAccessRoutes'));
router.use(require('./adminAiSettingsRoutes'));
router.use(require('./adminEmbeddingRoutes'));

module.exports = router;
