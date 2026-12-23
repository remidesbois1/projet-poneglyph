const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWithSupabase, roleAuth, withApp } = require('./helpers/routeHarness');

function setup() {
  const updates = [];
  const roles = { 'user-id': 'User', 'modo-id': 'Modo', 'admin-id': 'Admin' };
  const from = (table) => {
    let id;
    let update = null;
    const query = {
      select: () => query,
      update: (value) => { update = value; return query; },
      eq: (_column, value) => { id = value; return query; },
      maybeSingle: async () => (table === 'profiles'
        ? { data: { role: roles[id] }, error: null }
        : { data: { url_image: null, bulles: [] }, error: null }),
      then: (resolve) => { updates.push(update); resolve({ error: null }); },
    };
    return query;
  };
  const client = { from, auth: roleAuth() };
  const router = loadWithSupabase('../../src/routes/analysisRoutes', { supabase: client, supabaseAdmin: client });
  return { updates, mount: (app) => app.use('/api/analyse', router) };
}

const save = (url, role, extra = {}) => fetch(`${url}/api/analyse/page-description`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${role}` } : {}) },
  body: JSON.stringify({ id_page: 5, description: { content: 'Luffy', metadata: {} }, ...extra }),
});

test('only moderators and admins can rewrite a page description', async () => {
  const { updates, mount } = setup();
  await withApp(mount, async (url) => {
    assert.equal((await save(url)).status, 401);
    assert.equal((await save(url, 'User')).status, 403);
  });
  assert.deepEqual(updates, []);
});

test('failed providers keep the stored vectors and client vectors are ignored', async (t) => {
  t.mock.method(console, 'error', () => {});
  const keys = ['VOYAGE_API_KEY', 'GOOGLE_API_KEY', 'F2LLM_MODEL_PATH'].map((name) => [name, process.env[name]]);
  process.env.VOYAGE_API_KEY = '';
  process.env.GOOGLE_API_KEY = '';
  process.env.F2LLM_MODEL_PATH = 'missing-model';
  t.after(() => keys.forEach(([name, value]) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; }));

  const { updates, mount } = setup();
  await withApp(mount, async (url) => {
    const response = await save(url, 'Modo', { embedding_voyage: [1, 2, 3] });
    assert.equal(response.status, 200);
    assert.ok((await response.json()).missing_embeddings.includes('embedding_voyage'));
  });
  assert.deepEqual(updates, [{ description: { content: 'Luffy', metadata: {} } }]);
});
