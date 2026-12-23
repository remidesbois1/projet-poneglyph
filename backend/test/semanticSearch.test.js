const assert = require('node:assert/strict');
const test = require('node:test');
const { withApp } = require('./helpers/routeHarness');
const { MANGAS, createFakeSupabase } = require('./helpers/fakeSupabase');
const { createSearchRouter } = require('../src/routes/searchRoutes');
const { createProviderBudget, createSemanticSearchLimiter } = require('../src/middleware/semanticSearchLimits');
const { createSemanticSearch } = require('../src/services/semanticSearch');

const match = (id, similarity, extra = {}) => ({
  id,
  similarity,
  manga_slug: 'one-piece',
  tome_numero: 1,
  chapitre_numero: 1,
  numero_page: id,
  description: { content: `page ${id}`, metadata: { arc: 'East Blue', characters: ['Luffy'] } },
  ...extra,
});

function fixture({ rpc, embedders = {}, rerank, limits = { voyage: 100, gemini: 100 }, now } = {}) {
  const paid = { voyage: 0, gemini: 0, rerank: 0 };
  const count = (provider, call) => async (...args) => {
    paid[provider] += 1;
    return call ? call(...args) : [provider];
  };
  const fake = createFakeSupabase({
    tables: { mangas: MANGAS },
    roles: { modo: 'Modo', reader: 'User' },
    rpc: rpc || {
      match_pages_filtered: async () => ({ data: [match(1, 0.8), match(2, 0.6)], error: null }),
      match_pages_gemini_filtered: async () => ({ data: [match(2, 0.7), match(3, 0.5)], error: null }),
    },
  });
  const service = createSemanticSearch({
    client: fake.client,
    embedders: { voyage: count('voyage', embedders.voyage), gemini: count('gemini', embedders.gemini) },
    rerank: count('rerank', rerank || (async (_query, documents) => documents.map((_document, index) => ({ index, relevance_score: 0.9 - index / 10 })))),
    budget: createProviderBudget({ limits, now }),
  });
  const search = (options = {}) => service.search({
    query: 'Luffy', page: 1, limit: 10, signal: new AbortController().signal, ...options,
  });
  return { ...fake, paid, search, service };
}

const ids = ({ results }) => results.map((result) => result.page_id);

test('both providers are merged, and filters reach the database', async () => {
  const f = fixture();
  const found = await f.search({ filters: { manga: 'one-piece', tome: 3, characters: ['Zoro'], arc: 'Arlong' } });
  // Page 2 was found twice: 0.7 * 1.15 beats 0.8.
  assert.deepEqual(ids(found), [2, 1, 3]);
  assert.equal(found.totalCount, 3);
  assert.equal(found.partial, false);
  const { params } = f.calls.find((call) => call.rpc === 'match_pages_filtered');
  assert.deepEqual(
    [params.p_manga_slug, params.p_tome_numero, params.p_characters, params.p_arc, params.p_enabled_only],
    ['one-piece', 3, ['Zoro'], 'Arlong', true]
  );
});

test('every page of the results is reachable', async () => {
  const f = fixture();
  assert.deepEqual(ids(await f.search({ limit: 2 })), [2, 1]);
  const second = await f.search({ limit: 2, page: 2 });
  assert.deepEqual(ids(second), [3]);
  assert.equal(second.totalCount, 3);
  assert.deepEqual(ids(await f.search({ limit: 1, page: 2, rerank: true })), [1]);
});

test('before the migration, a deep legacy search is filtered here, hidden series included', async () => {
  const legacy = [
    ...Array.from({ length: 60 }, (_, index) => match(index + 1, 0.9)),
    match(100, 0.8, { manga_slug: 'secret', tome_numero: 7 }),
    match(101, 0.7, { tome_numero: 7 }),
    match(102, 0.6, { tome_numero: 7, description: JSON.stringify({ content: 'x', metadata: { arc: 'Alabasta', characters: ['Nami'] } }) }),
  ];
  const f = fixture({ rpc: {
    match_pages: async ({ match_count: count }) => ({ data: legacy.slice(0, count), error: null }),
    match_pages_gemini: async () => ({ data: [], error: null }),
  } });
  assert.deepEqual(ids(await f.search({ filters: { tome: 7 } })), [101, 102]);
  assert.deepEqual(ids(await f.search({ filters: { tome: 7, characters: ['nami'], arc: 'alaba' } })), [102]);
  assert.deepEqual(ids(await f.search({ filters: { tome: 7 }, includeHidden: true })), [100, 101, 102]);
  assert.equal(f.calls.filter((call) => call.rpc === 'match_pages_filtered').length, 1, 'the missing function is not asked again each time');
});

test('one provider down gives a partial result, both down give 503', async () => {
  const down = async () => { throw new Error('provider down'); };
  const withoutVoyage = await fixture({ embedders: { voyage: down } }).search();
  assert.deepEqual(ids(withoutVoyage), [2, 3]);
  assert.equal(withoutVoyage.partial, true);
  const withoutGemini = await fixture({ embedders: { gemini: down } }).search();
  assert.deepEqual(ids(withoutGemini), [1, 2]);
  assert.equal(withoutGemini.partial, true);
  await assert.rejects(fixture({ embedders: { voyage: down, gemini: down } }).search(), { statusCode: 503 });
});

test('identical queries are paid once, cached or in flight', async () => {
  const f = fixture();
  await Promise.all([f.search({ rerank: true }), f.search({ rerank: true, query: '  LUFFY ' })]);
  await f.search({ rerank: true, query: 'luffy', page: 2 });
  assert.deepEqual(f.paid, { voyage: 1, gemini: 1, rerank: 1 });
  await f.search({ query: 'zoro' });
  assert.equal(f.paid.voyage, 2);
});

test('the daily cap stops paid calls until the next day, and cached queries keep working', async () => {
  let time = Date.UTC(2026, 0, 1, 23);
  const f = fixture({ limits: { voyage: 1, gemini: 2 }, now: () => time });
  await f.search({ query: 'one' });
  assert.equal((await f.search({ query: 'two' })).partial, true, 'Voyage is exhausted, Gemini still answers');
  await assert.rejects(f.search({ query: 'three' }), { statusCode: 503 });
  assert.equal((await f.search({ query: 'one', rerank: true })).totalCount, 3, 'no budget left to rerank: vector order');
  assert.deepEqual(f.paid, { voyage: 1, gemini: 2, rerank: 0 });
  time += 2 * 3_600_000;
  assert.equal((await f.search({ query: 'three' })).partial, false);
});

test('reranking drops weak pages, and its failure keeps the vector ranking', async () => {
  const strong = fixture({ rerank: async () => [{ index: 0, relevance_score: 0.4 }, { index: 1, relevance_score: 0.8 }, { index: 2, relevance_score: 0.9 }] });
  assert.deepEqual(ids(await strong.search({ rerank: true })), [3, 1]);
  const broken = fixture({ rerank: async () => { throw new Error('down'); } });
  assert.deepEqual(ids(await broken.search({ rerank: true })), [2, 1, 3]);
});

function mount(service, client, options = {}) {
  const { createAuthMiddleware } = require('../src/middleware/auth');
  const router = createSearchRouter({
    client,
    semanticSearch: service,
    optionalAuth: createAuthMiddleware({ authClient: client, profileClient: client, optional: true }),
    semanticLimiter: createSemanticSearchLimiter({ skipAdmin: () => false, ...options }),
  });
  return (app) => app.use('/api/search', router);
}

test('the semantic limiter counts paid searches only', async () => {
  const f = fixture();
  await withApp(mount(f.service, f.client, { limit: 2 }), async (url) => {
    const get = async (query) => {
      const response = await fetch(`${url}/api/search?${query}`);
      return [response.status, await response.json()];
    };
    assert.equal((await get('q=x&mode=semantic'))[0], 400);
    assert.equal((await get('q=luffy&mode=semantic'))[0], 200);
    assert.equal((await get('q=luffy&mode=semantic'))[0], 200);
    const [status, body] = await get('q=luffy&mode=semantic');
    assert.equal(status, 429);
    assert.equal(body.code, 'SEMANTIC_RATE_LIMITED');
    assert.equal((await get('q=luffy'))[0], 200);
  });
});

test('only verified staff search hidden series', async () => {
  const f = fixture();
  await withApp(mount(f.service, f.client), async (url) => {
    for (const [token, enabledOnly] of [[null, true], ['reader', true], ['modo', false]]) {
      f.calls.length = 0;
      await fetch(`${url}/api/search?q=luffy&mode=semantic`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      assert.equal(f.calls.find((call) => call.rpc === 'match_pages_filtered').params.p_enabled_only, enabledOnly, String(token));
    }
  });
});

test('a client that leaves cancels the rest of the search', async () => {
  let answer;
  const f = fixture({ embedders: { voyage: () => new Promise((resolve) => { answer = resolve; }) } });
  await withApp(mount(f.service, f.client), async (url) => {
    const controller = new AbortController();
    const request = fetch(`${url}/api/search?q=luffy&mode=semantic&rerank=true`, { signal: controller.signal });
    while (!answer) await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    await assert.rejects(request);
    await new Promise((resolve) => setTimeout(resolve, 50));
    answer(['voyage']);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(!f.calls.some((call) => call.rpc === 'match_pages_filtered'));
    assert.equal(f.paid.rerank, 0);
  });
});

test('both providers down answer 503 with a French message', async (t) => {
  t.mock.method(console, 'error', () => {});
  const down = async () => { throw new Error('provider down'); };
  const f = fixture({ embedders: { voyage: down, gemini: down } });
  await withApp(mount(f.service, f.client), async (url) => {
    const response = await fetch(`${url}/api/search?q=luffy&mode=semantic`);
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, 'SEMANTIC_SEARCH_UNAVAILABLE');
    assert.match(body.error, /momentanément indisponible/);
  });
});
