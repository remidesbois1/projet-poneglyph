const { logger } = require('./logger');

// Docker kills the container 10 s after SIGTERM.
const SHUTDOWN_DEADLINE_MS = 8_000;

/** Stops accepting requests and background work, then exits, at the latest when the deadline expires. */
function createShutdown({
  server,
  stopBackgroundWork = () => {},
  deadlineMs = SHUTDOWN_DEADLINE_MS,
  exit = process.exit,
  log = logger,
}) {
  let started = false;

  return async function shutdown(reason, exitCode = 0) {
    if (started) return;
    started = true;
    log.info('shutdown_started', { reason });

    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => resolve('deadline'), deadlineMs);
    });
    const closed = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    const stopped = Promise.all([closed, Promise.resolve().then(stopBackgroundWork)]).then(
      () => 'clean',
      (error) => {
        log.error('shutdown_failed', { error });
        return 'failed';
      }
    );

    const outcome = await Promise.race([stopped, deadline]);
    clearTimeout(timer);
    if (outcome === 'deadline') {
      log.warn('shutdown_deadline_reached', { deadline_ms: deadlineMs });
      server.closeAllConnections();
    }
    exit(outcome === 'failed' ? 1 : exitCode);
  };
}

module.exports = { createShutdown };
