const assert = require('node:assert/strict');
const test = require('node:test');

const { loadWithSupabase, roleAuth, withApp } = require('./helpers/routeHarness');
const { mapBubbleReorderError } = require('../src/utils/bubbleReorder');

test('reorder RPC errors map to stable client responses', () => {
  assert.deepEqual(mapBubbleReorderError({ code: 'P0002' }), {
    status: 404,
    message: 'Page introuvable.',
  });
  assert.deepEqual(mapBubbleReorderError({ code: '42501', message: 'Page verrouillée.' }), {
    status: 403,
    message: 'Page verrouillée.',
  });
  assert.equal(mapBubbleReorderError({ code: '22023' }).status, 400);
  assert.equal(mapBubbleReorderError({ code: '22003' }).status, 400);
  assert.equal(mapBubbleReorderError({ code: '40001' }).status, 409);
  assert.equal(mapBubbleReorderError({ code: '55000' }).status, 409);
  assert.deepEqual(mapBubbleReorderError({ code: 'XX000', message: 'secret' }), {
    status: 500,
    message: "Erreur lors de la mise à jour de l'ordre.",
  });
});

test('PUT /bulles/reorder sends the signed-in actor and the page to the checked RPC only', async () => {
  const calls = [];
  const profile = (id) => ({ data: { role: { 'user-id': 'User', 'admin-id': 'Admin' }[id] }, error: null });
  let rpcError = null;
  const supabaseAdmin = {
    auth: roleAuth(),
    from: () => ({ select: () => ({ eq: (_column, id) => ({ maybeSingle: async () => profile(id) }) }) }),
    rpc: async (name, args) => { calls.push({ name, args }); return { data: null, error: rpcError }; },
  };
  const router = loadWithSupabase('../../src/routes/bulleRoutes', { supabaseAdmin });

  await withApp((app) => app.use('/bulles', router), async (url) => {
    const reorder = (headers = {}) => fetch(`${url}/bulles/reorder`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ pageId: 7, orderedBubbles: [{ id: 2, order: 1 }, { id: 1, order: 2 }] }),
    });
    assert.equal((await reorder()).status, 401);
    assert.deepEqual(calls, []);

    assert.equal((await reorder({ Authorization: 'Bearer User' })).status, 200);
    assert.deepEqual(calls, [{
      name: 'reorder_page_bubbles',
      args: { p_page_id: 7, p_actor_id: 'user-id', p_bubbles: [{ id: 2, order: 1 }, { id: 1, order: 2 }] },
    }]);

    rpcError = { code: '42501', message: 'Cette page ne peut plus être réordonnée.' };
    const refused = await reorder({ Authorization: 'Bearer User' });
    assert.equal(refused.status, 403);
    assert.deepEqual(await refused.json(), { error: 'Cette page ne peut plus être réordonnée.' });
  });
});
