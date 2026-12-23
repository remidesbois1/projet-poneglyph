const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const multer = require('multer');
const { buildApp, serve, stubDatabase } = require('./helpers/routeHarness');

function captureLogs(t) {
  const records = [];
  for (const method of ['log', 'warn', 'error']) {
    t.mock.method(console, method, (line) => {
      try { records.push(JSON.parse(line)); } catch { records.push({ text: line }); }
    });
  }
  return records;
}

const postJson = (url, body, headers = {}) => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
});

test('malformed and oversized JSON bodies get a logged JSON error', async (t) => {
  const logs = captureLogs(t);
  await serve(buildApp(), async (origin) => {
    const malformed = await postJson(`${origin}/api/login`, '{"email":');
    const body = await malformed.json();
    assert.equal(malformed.status, 400);
    assert.equal(body.code, 'INVALID_JSON');
    assert.equal(body.request_id, malformed.headers.get('x-request-id'));

    const oversized = await postJson(`${origin}/api/login`, JSON.stringify({ email: 'x'.repeat(1_100_000) }));
    assert.equal(oversized.status, 413);
    assert.equal((await oversized.json()).code, 'PAYLOAD_TOO_LARGE');

    const failure = logs.find((record) => record.event === 'http_request_failed');
    assert.equal(failure.request_id, body.request_id);
    assert.equal(failure.level, 'warn');
  });
});

test('only an Admin may send the large description of a volume', async (t) => {
  captureLogs(t);
  await serve(buildApp(), async (origin) => {
    const url = `${origin}/api/admin/tomes/batch-pages`;
    const large = JSON.stringify({ padding: 'x'.repeat(2_000_000) });
    assert.equal((await postJson(url, large, { authorization: 'Bearer User' })).status, 403);
    assert.equal((await postJson(url, large, { authorization: 'Bearer Admin' })).status, 400);
  });
});

test('unknown paths answer in JSON', async (t) => {
  captureLogs(t);
  await serve(buildApp(), async (origin) => {
    for (const path of ['/unknown', '/v1/unknown', '/api/pages/1/unknown']) {
      const response = await fetch(origin + path);
      assert.equal(response.status, 404);
      assert.equal((await response.json()).code, 'NOT_FOUND');
    }
  });
});

test('a rejected handler answers 500 with its request id, and its cause is logged without secrets', async (t) => {
  const logs = captureLogs(t);
  const database = stubDatabase();
  database.auth.signInWithPassword = async () => { throw new Error('socket closed for reader@example.com'); };
  await serve(buildApp({ database }), async (origin) => {
    const response = await postJson(`${origin}/api/login`, '{"email":"reader@example.com","password":"hunter2-secret"}');
    const body = await response.json();
    assert.equal(response.status, 500);
    assert.equal(body.code, 'INTERNAL_ERROR');
    assert.doesNotMatch(JSON.stringify(body), /socket/);

    const failure = logs.find((record) => record.event === 'http_request_failed');
    assert.equal(failure.request_id, body.request_id);
    assert.equal(failure.error.message, 'socket closed for [REDACTED_EMAIL]');
    assert.match(failure.error.stack, /app\.test\.js/);
    assert.doesNotMatch(JSON.stringify(logs), /hunter2|reader@/);
    assert.equal((await fetch(`${origin}/healthz`)).status, 200);
  });
});

test('login separates wrong credentials, unconfirmed accounts and an unavailable service', async (t) => {
  captureLogs(t);
  for (const [error, status, code] of [
    [{ status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' }, 401, 'INVALID_CREDENTIALS'],
    [{ status: 400, code: 'email_not_confirmed' }, 401, 'EMAIL_NOT_CONFIRMED'],
    [{ status: 0, name: 'AuthRetryableFetchError' }, 503, 'SUPABASE_UNAVAILABLE'],
    [{ status: 429 }, 503, 'SUPABASE_UNAVAILABLE'],
  ]) {
    const database = stubDatabase();
    database.auth.signInWithPassword = async () => ({ data: {}, error });
    await serve(buildApp({ database }), async (origin) => {
      const response = await postJson(`${origin}/api/login`, '{"email":"a@b.test","password":"x"}');
      assert.equal(response.status, status);
      assert.equal((await response.json()).code, code);
    });
  }
});

test('a banned visitor is refused on every route but the container probe', async (t) => {
  captureLogs(t);
  const database = stubDatabase(({ table }) => (table === 'banned_ips' ? { data: [{ ip: '198.51.100.7' }] } : undefined));
  await serve(buildApp({ database }), async (origin) => {
    const from = (ip, path, extra = {}) => fetch(origin + path, { headers: { 'x-forwarded-for': ip, ...extra } });
    for (const path of ['/', '/api/search?q=luffy', '/api/pages/1/image', '/v1/status', '/openapi.json']) {
      assert.equal((await from('198.51.100.7', path)).status, 403, path);
    }
    assert.equal((await from('198.51.100.7', '/', { 'cf-connecting-ip': '203.0.113.9' })).status, 403);
    assert.equal((await from('198.51.100.8', '/')).status, 200);
    assert.equal((await from('198.51.100.7', '/healthz')).status, 200);
  });
});

test('limits count each visitor separately, and a refusal is readable by the site and logged', async (t) => {
  const logs = captureLogs(t);
  await serve(buildApp({ limits: { global: 1 } }), async (origin) => {
    const from = (ip) => fetch(origin, { headers: { 'cf-connecting-ip': ip, origin: 'https://poneglyph.fr' } });
    assert.equal((await from('198.51.100.1')).status, 200);
    assert.equal((await from('198.51.100.2')).status, 200);
    const refused = await from('198.51.100.1');
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get('access-control-allow-origin'), 'https://poneglyph.fr');
    await refused.text();
    assert.ok(logs.some((record) => record.event === 'http_request_completed' && record.status === 429));
    assert.equal((await fetch(`${origin}/healthz`)).status, 200);
  });
});

test('every response carries the security headers, and HSTS only in production', async (t) => {
  captureLogs(t);
  for (const isProduction of [false, true]) {
    await serve(buildApp({ env: { isProduction } }), async (origin) => {
      const { headers } = await fetch(`${origin}/unknown`);
      assert.equal(headers.get('x-content-type-options'), 'nosniff');
      assert.equal(headers.get('x-frame-options'), 'DENY');
      assert.equal(headers.get('cross-origin-resource-policy'), 'cross-origin');
      assert.equal(headers.has('x-powered-by'), false);
      assert.equal(headers.has('strict-transport-security'), isProduction);
    });
  }
});

test('lines logged after an upload keep the request id', async (t) => {
  const logs = captureLogs(t);
  const { requestLogger } = require('../src/middleware/requestLogger');
  const { logger } = require('../src/utils/logger');
  const app = express();
  app.use(requestLogger);
  app.post('/', multer({ dest: require('node:os').tmpdir() }).single('file'), async (req, res) => {
    await require('node:fs/promises').rm(req.file.path);
    logger.info('upload_handled');
    res.sendStatus(204);
  });
  await serve(app, async (origin) => {
    const form = new FormData();
    form.set('file', new Blob([Buffer.alloc(300_000)]), 'page.bin');
    const response = await fetch(origin, { method: 'POST', body: form });
    assert.equal(response.status, 204);
    assert.equal(logs.find((record) => record.event === 'upload_handled').request_id, response.headers.get('x-request-id'));
  });
});
