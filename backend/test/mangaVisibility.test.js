const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWithSupabase, withApp } = require('./helpers/routeHarness');
const { MANGAS, createFakeSupabase, inChapter } = require('./helpers/fakeSupabase');

const [published, hidden] = MANGAS;
const STATUS = 'Validé';

// One page, chapter, volume and bubble per manga. Ids follow the manga id.
function fixture() {
  const pages = [published, hidden].map((manga) => ({
    id: manga.id, id_chapitre: manga.id, numero_page: 1, statut: 'completed', url_image: `r2://private/${manga.id}.png`,
    description: null, commentaire_moderation: 'note interne', ...inChapter(manga),
    bulles: [{ id: manga.id, id_page: manga.id, texte_propose: 'Je serai le roi des pirates', statut: STATUS, x: 1, y: 1, w: 5, h: 5, order: 1 }],
  }));
  const fake = createFakeSupabase({
    roles: { admin: 'Admin', modo: 'Modo', user: 'User' },
    tables: {
      mangas: MANGAS,
      tomes: MANGAS.map((manga) => ({
        id: manga.id, numero: 1, titre: 'T', cover_url: null, manga_id: manga.id, mangas: { ...manga },
        chapitres: [{ id: manga.id, numero: 1, titre: 'C', pages: [{ statut: 'completed' }] }],
      })),
      chapitres: MANGAS.map((manga) => ({ id: manga.id, numero: 1, titre: 'C', tomes: { numero: 1, titre: 'T', mangas: { ...manga } }, pages: [] })),
      pages,
      bulles: pages.map((page) => ({
        id: page.id, id_page: page.id, texte_propose: 'Je serai le roi des pirates', statut: STATUS, x: 1, y: 1, w: 5, h: 5,
        id_user_createur: 'user', order: 1, pages: page,
      })),
      bubble_history: [],
    },
    rpc: {
      search_ocr_page_candidates: async () => ({ data: [{ page_id: 1 }, { page_id: 2 }], error: null }),
    },
  });
  return fake;
}

const MOUNTS = {
  '/api/tomes': 'tomeRoutes',
  '/api/chapitres': 'chapitreRoutes',
  '/api/pages': 'pageRoutes',
  '/api/mangas': 'mangaRoutes',
  '/api/bulles': 'bulleRoutes',
  '/api/search': 'searchRoutes',
  '/v1': 'v1/publicRoutes',
  '/v2': 'v2/publicRoutes',
};

async function withApi(callback) {
  const fake = fixture();
  loadWithSupabase('../../src/routes/tomeRoutes', { supabaseAdmin: fake.client });
  await withApp((app) => {
    for (const [path, file] of Object.entries(MOUNTS)) app.use(path, require(`../src/routes/${file}`));
  }, (url) => callback((path, token, init = {}) => fetch(`${url}${path}`, {
    ...init,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers },
  }), fake));
}

test('a hidden manga looks missing to visitors and members, and stays open to staff', async () => {
  await withApi(async (call) => {
    for (const path of ['/api/chapitres/tome/', '/api/pages/', '/api/pages?id_chapitre=']) {
      for (const [token, status] of [[null, 404], ['user', 404], ['modo', 200], ['admin', 200]]) {
        assert.equal((await call(`${path}2`, token)).status, status, `${path}2 as ${token}`);
        assert.equal((await call(`${path}1`, token)).status, 200, `${path}1 as ${token}`);
      }
    }
    for (const [token, status] of [[null, 404], ['user', 404], ['modo', 200]]) {
      assert.equal((await call('/api/pages/2/bulles', token)).status, status);
      assert.equal((await call('/api/mangas/secret', token)).status, status);
    }
    for (const [token, status] of [['user', 404], ['modo', 200]]) {
      assert.equal((await call('/api/bulles/2/history', token)).status, status);
    }
    assert.equal((await call('/api/bulles/2/crop', 'user')).status, 404);
    for (const path of ['image', 'image/thumbnail', 'image/miniature']) {
      assert.equal((await call(`/api/pages/2/${path}`)).status, 404, path);
    }
    for (const path of ['image/original', 'image/original/thumbnail']) {
      assert.equal((await call(`/api/pages/2/${path}`, 'user')).status, 404, path);
    }
  });
});

test('lists and searches leave hidden mangas out, except for staff', async () => {
  await withApi(async (call) => {
    const body = JSON.stringify({ bubbles: [{ content: 'Je serai le roi des pirates' }] });
    const ocr = { method: 'POST', body, headers: { 'Content-Type': 'application/json' } };
    for (const [token, expected] of [[null, [1]], ['user', [1]], ['modo', [1, 2]]]) {
      const tomes = await (await call('/api/tomes', token)).json();
      assert.deepEqual(tomes.map((tome) => tome.id), expected);
      const found = await (await call('/api/search?q=pirates', token)).json();
      assert.deepEqual(found.results.map((result) => result.page_id), expected);
      assert.equal(found.totalCount, expected.length);
      const matched = await (await call('/api/search/ocr-match', token, ocr)).json();
      assert.deepEqual(matched.results.map((result) => result.page_id), expected);
    }
    const mangas = await (await call('/api/mangas')).json();
    assert.deepEqual(mangas.map((manga) => manga.slug), ['one-piece']);
  });
});

test('the public API never serves a hidden manga', async () => {
  await withApi(async (call) => {
    assert.equal((await (await call('/v1/tomes')).json()).data.length, 1);
    assert.equal((await (await call('/v1/search?q=pirates')).json()).results.length, 1);
    assert.deepEqual((await (await call('/v2/series')).json()).data.map((series) => series.slug), ['one-piece']);
    assert.equal((await call('/v2/series/secret/volumes')).status, 404);
    assert.equal((await call('/v2/series/secret/volumes/1/chapters')).status, 404);
    assert.equal((await call('/v2/series/secret/chapters/1/pages/1')).status, 404);
  });
});

test('a visitor without an account opens a page and its validated bubbles', async () => {
  await withApi(async (call, fake) => {
    fake.store.bulles.push({ ...fake.store.bulles[0], id: 9, statut: 'Proposé', texte_propose: 'brouillon' });
    const page = await (await call('/api/pages/1')).json();
    assert.equal(page.url_image, '/api/pages/1/image');
    assert.equal(page.commentaire_moderation, undefined);
    assert.doesNotMatch(JSON.stringify(page), /r2:/);
    const bubbles = await (await call('/api/pages/1/bulles')).json();
    assert.deepEqual(bubbles.map((bubble) => bubble.id), [1]);
  });
});

test('invalid identifiers answer 400 and unknown ones 404', async () => {
  await withApi(async (call) => {
    for (const path of ['/api/pages/abc', '/api/pages/0/bulles', '/api/pages/abc/image', '/api/pages', '/api/pages?id_chapitre=x', '/api/chapitres/tome/abc', '/v1/chapters/abc', '/v1/tomes/0/chapters']) {
      assert.equal((await call(path)).status, 400, path);
    }
    for (const path of ['/api/pages/77', '/api/pages/77/bulles', '/api/pages/77/image', '/api/chapitres/tome/77', '/api/mangas/unknown', '/v1/chapters/77', '/v1/tomes/77/chapters']) {
      assert.equal((await call(path)).status, 404, path);
    }
  });
});

test('no public read depends on the anonymous database role', async () => {
  const fake = fixture();
  const refused = () => { throw new Error('the anonymous client was used'); };
  loadWithSupabase('../../src/routes/tomeRoutes', { supabaseAdmin: fake.client, supabase: { auth: fake.client.auth, from: refused, rpc: refused } });
  await withApp((app) => {
    for (const [path, file] of Object.entries({ ...MOUNTS, '/api/stats': 'statsRoutes' })) app.use(path, require(`../src/routes/${file}`));
  }, async (url) => {
    for (const path of ['/api/tomes', '/api/chapitres/tome/1', '/api/mangas', '/api/mangas/one-piece', '/api/pages/1', '/api/search?q=pirates', '/api/stats/landing', '/v1/tomes', '/v2/series']) {
      assert.equal((await fetch(url + path)).status, 200, path);
    }
  });
});
