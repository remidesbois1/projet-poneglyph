const express = require('express');
const { HeadBucketCommand } = require('@aws-sdk/client-s3');
const { supabaseAdmin } = require('../config/supabaseClient');
const { logger } = require('../utils/logger');
const { getPrivatePagesBucketName, r2Client } = require('../utils/pageStorage');

const CACHE_MS = 15_000;
const TIMEOUT_MS = 3_000;

function createDependencyChecks({ database = supabaseAdmin, storageClient = r2Client } = {}) {
  return {
    async database() {
      const { error } = await database.from('mangas').select('id').limit(1);
      if (error) throw error;
    },
    async storage(signal) {
      await storageClient.send(new HeadBucketCommand({ Bucket: getPrivatePagesBucketName() }), { abortSignal: signal });
    },
  };
}

async function runCheck(name, check, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${name} did not answer within ${timeoutMs} ms`);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    await Promise.race([check(controller.signal), timeout]);
    return 'ok';
  } catch (error) {
    logger.error('readiness_check_failed', { check: name, error });
    return 'error';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * /healthz: the process answers. Used by the container HEALTHCHECK, so it must not depend on anything else.
 * /readyz: the database and the page storage answer. Read it after a deployment; never restart on it.
 */
function createHealthRouter({
  commit = null,
  checks = createDependencyChecks(),
  cacheMs = CACHE_MS,
  timeoutMs = TIMEOUT_MS,
  now = Date.now,
} = {}) {
  const router = express.Router();
  let cached = null;

  function readiness() {
    if (!cached || now() >= cached.expiresAt) {
      const names = Object.keys(checks);
      cached = {
        expiresAt: now() + cacheMs,
        result: Promise.all(names.map((name) => runCheck(name, checks[name], timeoutMs)))
          .then((states) => Object.fromEntries(names.map((name, index) => [name, states[index]]))),
      };
    }
    return cached.result;
  }

  router.get('/healthz', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ status: 'ok', commit });
  });
  router.get('/readyz', async (req, res) => {
    const states = await readiness();
    const ready = Object.values(states).every((state) => state === 'ok');
    res.set('Cache-Control', 'no-store').status(ready ? 200 : 503)
      .json({ status: ready ? 'ready' : 'unavailable', commit, checks: states });
  });
  return router;
}

module.exports = { createHealthRouter };
