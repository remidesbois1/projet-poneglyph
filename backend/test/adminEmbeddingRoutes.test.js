const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const { createScriptedDatabase, filterValue } = require('./helpers/scriptedDatabase');
const { loadWithSupabase, withApp } = require('./helpers/routeHarness');

const BASE = '/api/admin/ai-models';
const PAGE = {
  id: 5,
  description: JSON.stringify({ content: 'Luffy', metadata: { arc: 'Wano', characters: [] } }),
  bulles: [{ texte_propose: 'Bonjour', statut: 'Validé', order: 1 }],
};

function setup(t, respond) {
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, () => {});
  process.env.F2LLM_MODEL_PATH = 'missing-model';
  t.after(() => delete process.env.F2LLM_MODEL_PATH);
  const { client, calls } = createScriptedDatabase(respond);
  const router = loadWithSupabase('../../src/routes/adminRoutes', { supabaseAdmin: client });
  return { calls, mount: (app) => app.use('/api/admin', router) };
}

const call = (url, method, path, { role = 'Admin', body } = {}) => fetch(`${url}${BASE}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${role}` } : {}) },
  body: body && JSON.stringify(body),
});

test('embedding administration needs the admin role', async (t) => {
  const { calls, mount } = setup(t, () => ({}));
  await withApp(mount, async (url) => {
    for (const [method, path] of [
      ['GET', '/backfills'], ['POST', '/backfills/voyage/stop'], ['POST', '/trigger-backfill'],
      ['POST', '/rebuild-page-semantic-data'], ['GET', '/semantic-rebuild-status'],
    ]) {
      assert.equal((await call(url, method, path, { role: null })).status, 401, path);
      assert.equal((await call(url, method, path, { role: 'Modo' })).status, 403, path);
    }
  });
  assert.deepEqual(calls, []);
});

test('a double click starts one backfill, which can be followed and stopped', async (t) => {
  let answer;
  const post = t.mock.method(axios, 'post', () => new Promise((resolve) => { answer = resolve; }));
  const { mount } = setup(t, (query) => {
    if (query.options?.head) return { count: 1 };
    if (query.op === 'update') return { data: { id: 5 } };
    return { data: filterValue(query, 'gt', 'id') === 0 ? [PAGE] : [] };
  });
  await withApp(mount, async (url) => {
    // The interface sends the manga in the body.
    const started = await call(url, 'POST', '/trigger-backfill-voyage', { body: { manga: 'one-piece' } });
    assert.equal(started.status, 202);
    assert.equal((await started.json()).backfill.manga, 'one-piece');
    const second = await call(url, 'POST', '/trigger-backfill-voyage');
    assert.equal(second.status, 409);
    assert.equal((await second.json()).code, 'BACKFILL_RUNNING');

    const { backfills } = await (await call(url, 'GET', '/backfills?manga=one-piece')).json();
    assert.deepEqual(backfills.map((run) => [run.provider, run.status]), [['voyage', 'running'], ['gemini', 'idle'], ['f2llm', 'idle']]);

    const stopped = await call(url, 'POST', '/backfills/voyage/stop');
    assert.equal(stopped.status, 202);
    assert.equal((await stopped.json()).status, 'stopping');
    answer({ data: { data: [{ embedding: Array(1024).fill(0.1) }] } });
    await require('../src/jobs/embeddingBackfill').embeddingBackfills.stopAll();
    assert.equal((await call(url, 'POST', '/backfills/voyage/stop')).status, 409);
    assert.equal((await call(url, 'POST', '/backfills/other/stop')).status, 400);
    assert.equal((await call(url, 'POST', '/trigger-backfill-f2llm')).status, 503);
  });
  assert.equal(post.mock.callCount(), 1);
});
