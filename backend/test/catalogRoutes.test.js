const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWithSupabase, withApp } = require('./helpers/routeHarness');
const { MANGAS, createFakeSupabase, inChapter } = require('./helpers/fakeSupabase');

const [published, hidden] = MANGAS;

function mount(fake, ...files) {
  loadWithSupabase('../../src/routes/statsRoutes', { supabaseAdmin: fake.client });
  return (app) => files.forEach((file) => app.use(`/${file}`, require(`../src/routes/${file}`)));
}

const bubble = (id, extra = {}, place = {}) => ({
  id, texte_propose: 'un deux trois', statut: 'Validé', x: 1, y: 2, w: 3, h: 4,
  pages: { id, numero_page: place.page ?? 1, description: null, ...inChapter(place.manga || published, place) }, ...extra,
});

test('landing statistics count past the 1000-row limit and ignore drafts and hidden series', async () => {
  const fake = createFakeSupabase({ tables: {
    chapitres: [{ id: 1, tomes: { mangas: published } }, { id: 2, tomes: { mangas: hidden } }],
    pages: [{ id: 1, ...inChapter(published) }, { id: 2, ...inChapter(hidden) }],
    bulles: [
      ...Array.from({ length: 2_500 }, (_, index) => bubble(index + 1)),
      bubble(9_001, { statut: 'Rejeté' }),
      bubble(9_002, {}, { manga: hidden }),
      bubble(9_003, { texte_propose: '' }),
    ],
  } });
  await withApp(mount(fake, 'statsRoutes'), async (url) => {
    const [first] = await Promise.all([fetch(`${url}/statsRoutes/landing`), fetch(`${url}/statsRoutes/landing`)]);
    assert.deepEqual(await first.json(), { chapters: 1, pages: 1, bubbles: 2_500, words: 7_500 });
    const queries = fake.calls.length;
    await fetch(`${url}/statsRoutes/landing`);
    assert.equal(fake.calls.length, queries, 'concurrent and later calls share one computation');
  });
});

test('the contributor ranking does not publish account ids', async () => {
  const fake = createFakeSupabase({ rpc: { get_top_contributors: async () => ({ data: [{ user_id: 'uuid', username: 'nami', bounty: 3 }], error: null }) } });
  await withApp(mount(fake, 'statsRoutes'), async (url) => {
    assert.deepEqual(await (await fetch(`${url}/statsRoutes/top-contributors`)).json(), [{ username: 'nami', bounty: 3 }]);
  });
});

test('personal submissions validate paging and survive a page past the end', async () => {
  const fake = createFakeSupabase({
    roles: { user: 'User' },
    tables: {
      bulles: [1, 2, 3].map((id) => bubble(id, { id_user_createur: id === 3 ? 'other' : 'user', created_at: `2026-01-0${id}` })),
      pages: [
        { id: 1, numero_page: 1, statut: 'in_progress', commentaire_moderation: 'À revoir', bulles: [{ id: 1, id_user_createur: 'user' }], ...inChapter(published) },
        { id: 2, numero_page: 2, statut: 'in_progress', commentaire_moderation: null, bulles: [{ id: 2, id_user_createur: 'user' }], ...inChapter(published) },
      ],
    },
  });
  await withApp(mount(fake, 'userRoutes'), async (url) => {
    const get = async (query) => {
      const response = await fetch(`${url}/userRoutes/${query}`, { headers: { Authorization: 'Bearer user' } });
      return [response.status, await response.json()];
    };
    for (const query of ['limit=abc', 'page=0', 'limit=101', 'page=1.5']) assert.equal((await get(`bulles?${query}`))[0], 400, query);
    const [status, body] = await get('bulles?manga=one-piece&limit=1');
    assert.equal(status, 200);
    assert.equal(body.totalCount, 2);
    assert.deepEqual(body.results.map((row) => row.id), [2]);
    assert.deepEqual((await get('bulles?page=50'))[1], { results: [], totalCount: 2 });

    const [, refused] = await get('pages-refusees?manga=one-piece');
    assert.deepEqual(refused.map((page) => [page.id, page.commentaire_moderation, page.bulles]), [[1, 'À revoir', undefined]]);
  });
});

function keywordFixture() {
  return createFakeSupabase({ tables: { bulles: [
    // The oldest rows belong to a late volume: insertion order is not reading order.
    ...Array.from({ length: 1_100 }, (_, index) => bubble(index + 1, {}, { tome: 9, chapitre: 80, page: index + 1 })),
    bubble(5_001, {}, { tome: 2, chapitre: 9, page: 4 }),
    bubble(5_002, {}, { tome: 1, chapitre: 1, page: 2 }),
    bubble(5_003, { statut: 'Proposé' }, { tome: 1 }),
    bubble(5_004, { texte_propose: '100 % sûr' }, { tome: 1 }),
  ] } });
}

test('keyword search reads every match, in reading order, with filters in the database', async () => {
  const fake = keywordFixture();
  await withApp(mount(fake, 'searchRoutes'), async (url) => {
    const get = async (query) => (await fetch(`${url}/searchRoutes?${query}`)).json();
    const first = await get('q=deux&limit=3');
    assert.equal(first.totalCount, 1_102);
    assert.deepEqual(first.results.map((result) => result.id), [5_002, 5_001, 1]);
    assert.equal(first.results[0].context, 'Tome 1 - Chap. 1 - Page 2');
    assert.equal((await get('q=deux&limit=100&page=12')).results.length, 2);
    assert.deepEqual((await get('q=deux&tome=2')).results.map((result) => result.id), [5_001]);
    assert.equal((await get('q=deux&manga=autre-serie')).totalCount, 0);
    assert.deepEqual((await get(`q=${encodeURIComponent('0 %')}`)).results.map((result) => result.id), [5_004], '% is searched literally');

    fake.calls.length = 0;
    await get(`q=deux&arc=East_Blue&characters=${encodeURIComponent(JSON.stringify(['Zo"ro', 'Nami']))}`);
    const { filters } = fake.calls.find((call) => call.table === 'bulles');
    assert.ok(filters.some(([operator, path, value]) => operator === 'ilike' && path.endsWith('->>arc') && value === '%East\\_Blue%'));
    assert.deepEqual(filters.find(([operator]) => operator === 'or').slice(1), [
      'description->metadata->>characters.ilike."%Zo\\"ro%",description->metadata->>characters.ilike."%Nami%"',
      { referencedTable: 'pages' },
    ]);
  });
});

test('a failing filter query is an error, never unfiltered results', async (t) => {
  t.mock.method(console, 'error', () => {});
  const fake = keywordFixture();
  fake.store.bulles = Object.assign(new Error('URI too long'), { code: '414' });
  await withApp(mount(fake, 'searchRoutes'), async (url) => {
    assert.equal((await fetch(`${url}/searchRoutes?q=deux&manga=one-piece`)).status, 500);
  });
});
