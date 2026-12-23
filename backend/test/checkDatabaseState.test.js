const assert = require('node:assert/strict');
const test = require('node:test');
const { checkDatabase } = require('../scripts/check_db_state');
const migrations = require('../sql/migrations.json').map(({ file }) => file);

function fakeRest({ definitions, rpcs = [], recorded = [], anonReads = [] }) {
  const requests = [];
  const fetchImpl = async (url, { method, headers }) => {
    const resource = url.split('/rest/v1/')[1];
    requests.push({ resource, method });
    if (resource === '') {
      return Response.json({
        definitions: Object.fromEntries(Object.entries(definitions).map(([table, columns]) => [table, { properties: Object.fromEntries(columns.map((name) => [name, {}])) }])),
        paths: Object.fromEntries(rpcs.map((name) => [`/rpc/${name}`, {}])),
      });
    }
    if (headers.apikey === 'service') return Response.json(recorded.map((filename) => ({ filename })));
    return new Response(null, { status: anonReads.includes(resource.split('?')[0]) ? 200 : 401 });
  };
  return { requests, check: () => checkDatabase({ url: 'https://db.test/', anonKey: 'anon', serviceKey: 'service', fetchImpl }) };
}

test('without a register, only the objects seen by REST decide, and exposed tables are listed', async () => {
  const { check, requests } = fakeRest({
    definitions: { mangas: ['id'], pages: ['id', 'embedding_f2llm'], profiles: ['id'] },
    rpcs: ['reorder_page_bubbles'],
    anonReads: ['mangas', 'pages', 'profiles'],
  });
  const result = await check();
  const state = (file) => result.states.find((entry) => entry.file.includes(file)).state;
  assert.equal(state('add_f2llm'), 'appliquée');
  assert.equal(state('secure_bubble_reordering'), 'appliquée');
  assert.equal(state('add_resumable_chapter_imports'), 'absente');
  assert.equal(state('protect_page_media'), 'inconnue');
  assert.deepEqual(result.exposed, ['pages', 'profiles']);
  assert.ok(requests.every(({ method }) => ['GET', 'HEAD'].includes(method)));
});

test('the register decides once it exists, but never against a missing object', async () => {
  const recorded = migrations.filter((file) => !file.includes('_05_privacy'));
  const { check } = fakeRest({
    definitions: {
      pages: ['embedding_f2llm', 'description_model'], training_jobs: ['id'], llm_prompts: ['key'],
      ocr_batch_jobs: ['id'], admin_bubble_audit: ['id'], schema_migrations: ['filename'],
    },
    rpcs: ['moderate_proposed_bubble', 'reorder_page_bubbles', 'match_pages_filtered', 'anonymize_and_delete_user'],
    recorded,
  });
  const result = await check();
  assert.deepEqual(result.missing, ['2026-08-01_add_resumable_chapter_imports.sql', '2026-12-23_05_privacy.sql']);
  assert.deepEqual(result.exposed, []);
});
