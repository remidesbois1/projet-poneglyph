require('node:dns').setDefaultResultOrder('ipv4first');
require('dotenv').config();

const { loadEnv } = require('./config/env');
const { createShutdown } = require('./utils/gracefulShutdown');
const { captureConsole, logger } = require('./utils/logger');

// A chapter archive can weigh 512 MB; Node cuts a request received in more than 5 minutes by default.
const REQUEST_TIMEOUT_MS = 30 * 60 * 1000;

function startServer(env) {
  // Loaded after validation: these modules read the environment when they are required.
  const { createApp } = require('./app');
  const { startChapterImportWorker } = require('./jobs/chapterImportWorker');
  const { embeddingBackfills } = require('./jobs/embeddingBackfill');

  const server = createApp({ env }).listen(env.port, () => {
    logger.info('server_started', { port: env.port, commit: env.commit });
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;

  let chapterImportWorker = null;
  if (env.chapterImportWorkerEnabled) {
    try {
      chapterImportWorker = startChapterImportWorker();
    } catch (error) {
      // Imports need a page bucket, which a development environment may not have.
      logger.error('chapter_import_worker_unavailable', { error });
    }
  }

  const shutdown = createShutdown({
    server,
    stopBackgroundWork: () => Promise.all([chapterImportWorker?.stop(), embeddingBackfills.stopAll()]),
  });
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  // The state of the process is unknown after this: finish the current requests, then let Docker restart it.
  process.on('uncaughtException', (error) => {
    logger.error('uncaught_exception', { error });
    shutdown('uncaughtException', 1);
  });
}

function main() {
  let env;
  try {
    env = loadEnv();
  } catch (error) {
    logger.error('invalid_environment', { problems: error.problems });
    process.exitCode = 1;
    return;
  }
  if (env.isProduction) captureConsole();
  if (env.missingRecommended.length > 0) logger.warn('environment_incomplete', { missing: env.missingRecommended });
  process.on('unhandledRejection', (error) => logger.error('unhandled_rejection', { error }));
  startServer(env);
}

if (require.main === module) main();
