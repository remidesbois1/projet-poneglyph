const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWithSupabase, withApp } = require('./helpers/routeHarness');

function searchApp(rpc) {
  const router = loadWithSupabase('../../src/routes/searchRoutes', { supabaseAdmin: { rpc } });
  return (app) => app.use('/api/search', router);
}

function abortable(run) {
  return () => ({ abortSignal: (signal) => run(signal) });
}

const post = (url) => fetch(`${url}/api/search/ocr-match`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ bubbles: [{ content: 'Je serai le roi des pirates' }] }),
});

test('a database failure in the public OCR search answers 500 and keeps the API alive', async (t) => {
  t.mock.method(console, 'error', () => {});
  await withApp(searchApp(abortable(async () => ({ data: null, error: { message: 'unreachable' } }))), async (url) => {
    assert.equal((await post(url)).status, 500);
    assert.equal((await post(url)).status, 500);
  });
});

test('a slow database answers 504 with the budget code', async (t) => {
  t.mock.method(console, 'error', () => {});
  const never = (signal) => new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve({ data: null, error: { name: 'AbortError', message: 'aborted' } }));
  });
  await withApp(searchApp(abortable(never)), async (url) => {
    const response = await post(url);
    assert.equal(response.status, 504);
    assert.equal((await response.json()).code, 'OCR_SEARCH_BUDGET_EXCEEDED');
  });
});

test('a search function missing from the database answers 503 with a French message', async (t) => {
  t.mock.method(console, 'error', () => {});
  const missing = async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
  await withApp(searchApp(abortable(missing)), async (url) => {
    const response = await post(url);
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, 'OCR_SEARCH_UNAVAILABLE');
    assert.match(body.error, /recherche par image n’est pas encore disponible/);
  });
});
