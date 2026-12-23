const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const { createScriptedDatabase, filterValue } = require('./helpers/scriptedDatabase');
const { loadWithSupabase, withApp } = require('./helpers/routeHarness');

const DESCRIPTION = { content: 'Luffy', metadata: { arc: '', characters: [] } };

function setup(t, respond = (call) => ({ data: call.op === 'update' ? { id: 5 } : { url_image: null, bulles: [] } })) {
  t.mock.method(console, 'error', () => {});
  const { client, calls } = createScriptedDatabase(respond);
  const router = loadWithSupabase('../../src/routes/analysisRoutes', { supabaseAdmin: client });
  return { calls, mount: (app) => app.use('/api/analyse', router) };
}

const save = (url, role, extra = {}) => fetch(`${url}/api/analyse/page-description`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${role}` } : {}) },
  body: JSON.stringify({ id_page: 5, description: { content: 'Luffy', metadata: {} }, ...extra }),
});

test('only moderators and admins can rewrite a page description', async (t) => {
  const { calls, mount } = setup(t);
  await withApp(mount, async (url) => {
    assert.equal((await save(url)).status, 401);
    assert.equal((await save(url, 'User')).status, 403);
  });
  assert.deepEqual(calls, []);
});

test('failed providers keep the stored vectors and client vectors are ignored', async (t) => {
  process.env.F2LLM_MODEL_PATH = 'missing-model';
  t.after(() => delete process.env.F2LLM_MODEL_PATH);
  t.mock.method(axios, 'post', async () => { throw new Error('provider down'); });
  const { calls, mount } = setup(t);
  await withApp(mount, async (url) => {
    const response = await save(url, 'Modo', { embedding_voyage: [1, 2, 3] });
    assert.equal(response.status, 200);
    // The optional F2LLM model is not installed: it is not reported as missing.
    assert.deepEqual((await response.json()).missing_embeddings, ['embedding_voyage', 'embedding_gemini']);
  });
  assert.deepEqual(calls.filter((call) => call.op === 'update').map((call) => call.values), [
    { description: DESCRIPTION, embedding_text_version: null },
  ]);
});

test('invalid requests, missing pages and failures have distinct statuses without internal messages', async (t) => {
  let result = { data: null };
  const { mount } = setup(t, () => result);
  await withApp(mount, async (url) => {
    assert.equal((await save(url, 'Modo', { id_page: 'abc' })).status, 400);
    assert.equal((await save(url, 'Modo', { description: [] })).status, 400);
    assert.equal((await save(url, 'Modo')).status, 404);
    result = { error: { code: 'XX000', message: 'secret database detail' } };
    const failure = await save(url, 'Modo');
    assert.equal(failure.status, 500);
    assert.doesNotMatch(await failure.text(), /secret/);
  });
});

test('metadata suggestions read every page of the manga, not only the first batch', async (t) => {
  const pages = Array.from({ length: 1_250 }, (_, index) => ({
    id: index + 1,
    description: index % 2
      ? { content: 'x', metadata: { arc: 'Wano', characters: ['Luffy'] } }
      : JSON.stringify({ content: 'x', metadata: { arc: '', characters: [`Personnage ${index}`] } }),
  }));
  const { calls, mount } = setup(t, (call) => {
    const after = filterValue(call, 'gt', 'id');
    return { data: pages.slice(after, after + call.filters.find(([name]) => name === 'limit')[1]) };
  });
  await withApp(mount, async (url) => {
    const response = await fetch(`${url}/api/analyse/metadata-suggestions?manga=one-piece`);
    const { characters, arcs } = await response.json();
    assert.equal(characters.length, 626);
    assert.ok(characters.includes('Personnage 1248'));
    assert.deepEqual(arcs, ['Wano']);
  });
  assert.ok(calls.every((call) => filterValue(call, 'eq', 'chapitres.tomes.mangas.slug') === 'one-piece'));
});
