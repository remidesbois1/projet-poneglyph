const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWithSupabase, withApp } = require('./helpers/routeHarness');
const { createFakeSupabase, inChapter } = require('./helpers/fakeSupabase');

const MANGA_A = { id: 1, slug: 'serie-a', titre: 'Série A', enabled: true };
const MANGA_B = { id: 2, slug: 'serie-b', titre: 'Série B', enabled: true };

// Pages 1 and 2 belong to series A, page 3 to series B. All wait for review.
function fixture({ failingBubbles = [] } = {}) {
  const pages = [[1, MANGA_A], [2, MANGA_A], [3, MANGA_B]].map(([id, manga]) => ({
    id, numero_page: id, statut: 'pending_review', commentaire_moderation: null, created_at: `2026-01-0${id}`,
    url_image: 'r2://private/page.png', embedding_voyage: [1, 2, 3], ...inChapter(manga),
    bulles: [{ statut: 'Proposé', count: 2 }],
  }));
  const bubbles = pages.flatMap((page) => [1, 2].map((index) => ({
    id: page.id * 10 + index, id_page: page.id, texte_propose: 'Texte', statut: 'Proposé', created_at: `2026-01-0${index}`, pages: page,
  })));
  const fake = createFakeSupabase({
    roles: { admin: 'Admin', modo: 'Modo', user: 'User' },
    tables: { pages, bulles: bubbles, bubble_history: [] },
    rpc: {
      moderate_proposed_bubble: async ({ p_actor_id: actor, p_bubble_id: id, p_decision: decision }) => {
        assert.ok(['admin', 'modo'].includes(actor));
        assert.equal(decision, 'validate');
        if (failingBubbles.includes(id)) return { data: null, error: { code: '08006', message: 'connection lost' } };
        const bubble = fake.store.bulles.find((candidate) => candidate.id === id);
        if (bubble.statut !== 'Proposé') return { data: null, error: { code: '55000', message: 'déjà modérée' } };
        const before = { ...bubble };
        bubble.statut = 'Validé';
        return { data: { before, after: { ...bubble } }, error: null };
      },
    },
  });
  return fake;
}

async function withModeration(fake, callback) {
  loadWithSupabase('../../src/routes/moderationRoutes', { supabaseAdmin: fake.client });
  await withApp((app) => {
    app.use('/api/moderation', require('../src/routes/moderationRoutes'));
    app.use('/api/bulles', require('../src/routes/bulleRoutes'));
    const pageRoutes = require('../src/routes/pageRoutes');
    app.use('/api/pages', pageRoutes.router || pageRoutes);
  }, (url) => callback(async (method, path, { token = 'admin', body } = {}) => {
    const response = await fetch(url + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    return { status: response.status, body: await response.json() };
  }));
}

const statuses = (rows, key = 'id') => Object.fromEntries(rows.map((row) => [row[key], row.statut]));

test('completing a page from the editor publishes its bubbles, or leaves the page as it was', async () => {
  const complete = (call, id) => call('PUT', `/api/pages/${id}/status`, { body: { statut: 'completed' } });
  const fake = fixture({ failingBubbles: [21] });
  await withModeration(fake, async (call) => {
    assert.equal((await complete(call, 1)).status, 200);
    assert.equal((await complete(call, 2)).status, 409);
  });
  assert.deepEqual(statuses(fake.store.pages), { 1: 'completed', 2: 'pending_review', 3: 'pending_review' });
  const bubbles = statuses(fake.store.bulles);
  assert.deepEqual([bubbles[11], bubbles[12], bubbles[21], bubbles[31]], ['Validé', 'Validé', 'Proposé', 'Proposé']);
});

test('approving every page of a series publishes its bubbles and leaves the other series alone', async () => {
  const fake = fixture();
  await withModeration(fake, async (call) => {
    assert.equal((await call('PUT', '/api/moderation/pages/approve-all')).status, 400, 'the series is required');
    assert.equal((await call('PUT', '/api/moderation/pages/approve-all?manga=serie-a', { token: 'modo' })).status, 403);
    const { status, body } = await call('PUT', '/api/moderation/pages/approve-all?manga=serie-a');
    assert.equal(status, 200);
    assert.deepEqual(body, { pages: 2, publishedBubbles: 4, failedPages: 0 });
  });
  assert.deepEqual(statuses(fake.store.pages), { 1: 'completed', 2: 'completed', 3: 'pending_review' });
  assert.deepEqual(statuses(fake.store.bulles), { 11: 'Validé', 12: 'Validé', 21: 'Validé', 22: 'Validé', 31: 'Proposé', 32: 'Proposé' });
  assert.deepEqual(
    fake.store.bubble_history.map((entry) => [entry.bubble_id, entry.user_id, entry.action, entry.old_data.statut, entry.new_data.statut]),
    [11, 12, 21, 22].map((id) => [id, 'admin', 'validate', 'Proposé', 'Validé'])
  );
});

test('validating every bubble is limited to one series and audited', async () => {
  const fake = fixture({ failingBubbles: [12] });
  fake.store.bulles.find((bubble) => bubble.id === 11).texte_propose = 'Autre';
  await withModeration(fake, async (call) => {
    assert.equal((await call('PUT', '/api/bulles/validate-all')).status, 400);
    const { status, body } = await call('PUT', '/api/bulles/validate-all?manga=serie-a');
    assert.equal(status, 200);
    assert.deepEqual(body, { validated: 3, skipped: 0, failed: 1 });
  });
  assert.equal(statuses(fake.store.bulles)[31], 'Proposé');
  assert.equal(fake.store.bubble_history.length, 3);
});

test('approving a page publishes its bubbles in the same action', async () => {
  const fake = fixture();
  await withModeration(fake, async (call) => {
    const { status, body } = await call('PUT', '/api/moderation/pages/1/approve', { token: 'modo' });
    assert.equal(status, 200);
    assert.deepEqual(body, { id: 1, statut: 'completed', publishedBubbles: 2 });

    const again = await call('PUT', '/api/moderation/pages/1/approve');
    assert.equal(again.status, 409);
    assert.match(again.body.error, /elle est terminée/);
    assert.equal((await call('PUT', '/api/moderation/pages/99/approve')).status, 404);
    assert.equal((await call('PUT', '/api/moderation/pages/abc/approve')).status, 400);
  });
  assert.deepEqual(statuses(fake.store.pages), { 1: 'completed', 2: 'pending_review', 3: 'pending_review' });
});

test('a page whose bubble could not be validated stays in review and says so', async () => {
  const fake = fixture({ failingBubbles: [12] });
  await withModeration(fake, async (call) => {
    const { status, body } = await call('PUT', '/api/moderation/pages/1/approve');
    assert.equal(status, 409);
    assert.equal(body.failedBubbles, 1);
    assert.equal(body.publishedBubbles, 1);
    assert.match(body.error, /reste en attente/);
    const all = await call('PUT', '/api/moderation/pages/approve-all?manga=serie-a');
    assert.deepEqual(all.body, { pages: 1, publishedBubbles: 2, failedPages: 1 });
  });
  assert.equal(statuses(fake.store.pages)[1], 'pending_review');
});

test('rejecting a page keeps its bubbles and reports what remains', async () => {
  const fake = fixture();
  await withModeration(fake, async (call) => {
    const { status, body } = await call('PUT', '/api/moderation/pages/1/reject', { token: 'modo', body: { comment: 'Relire la case 3' } });
    assert.equal(status, 200);
    assert.equal(body.statut, 'in_progress');
    assert.equal(body.commentaire_moderation, 'Relire la case 3');
    assert.equal(body.pendingBubbles, 2);
    assert.equal((await call('PUT', '/api/moderation/pages/1/reject', { body: { comment: 'encore' } })).status, 409);
    assert.equal((await call('PUT', '/api/moderation/pages/99/reject')).status, 404);
  });
  assert.equal(statuses(fake.store.bulles)[11], 'Proposé');
});

test('both review lists are filtered by series, name it and never expose the storage', async () => {
  const fake = fixture();
  await withModeration(fake, async (call) => {
    const pages = (await call('GET', '/api/moderation/pages?manga=serie-a', { token: 'modo' })).body;
    assert.deepEqual(pages.map((page) => page.id), [1, 2]);
    assert.equal(pages[0].pending_bubbles, 2);
    assert.equal(pages[0].chapitres.tomes.mangas.titre, 'Série A');
    assert.equal(pages[0].url_image, '/api/pages/1/image');
    assert.equal((await call('GET', '/api/moderation/pages')).body.length, 3);
    assert.doesNotMatch(fake.calls.find((entry) => entry.table === 'pages').select, /url_image|embedding|\*/);

    const pending = (await call('GET', '/api/bulles/pending?manga=serie-b&limit=1')).body;
    assert.equal(pending.totalCount, 2);
    assert.equal(pending.results[0].id, 31);
    assert.equal(pending.results[0].pages.id, 3);
    assert.equal(pending.results[0].crop_url, '/api/bulles/31/crop');
    assert.deepEqual((await call('GET', '/api/bulles/pending?manga=serie-b&page=9')).body, { results: [], totalCount: 2 });
    assert.equal((await call('GET', '/api/moderation/pages', { token: 'user' })).status, 403);
  });
});

test('more than a thousand pages under review are all listed', async () => {
  const fake = fixture();
  const [model] = fake.store.pages;
  fake.store.pages = Array.from({ length: 1_203 }, (_, index) => ({ ...model, id: index + 1 }));
  await withModeration(fake, async (call) => {
    assert.equal((await call('GET', '/api/moderation/pages?manga=serie-a')).body.length, 1_203);
  });
});

test('deleting the bubbles of a page goes through the audited function', async () => {
  const fake = fixture();
  fake.client.rpc = async (name, params) => {
    assert.equal(name, 'delete_page_bubbles');
    assert.deepEqual(params, { p_actor_id: 'admin', p_page_ids: [1] });
    return { data: 2, error: null };
  };
  await withModeration(fake, async (call) => {
    assert.deepEqual((await call('DELETE', '/api/bulles/page/1')).body, { deleted: 2 });
  });
});
