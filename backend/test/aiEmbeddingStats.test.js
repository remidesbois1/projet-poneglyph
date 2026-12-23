const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { createScriptedDatabase } = require('./helpers/scriptedDatabase');
const { loadWithSupabase, withApp } = require('./helpers/routeHarness');

test('embedding stats use a private lightweight RPC instead of transferring vectors', () => {
  const sql = fs.readFileSync(path.resolve(__dirname, '../sql/2026-08-19_optimize_ai_embedding_stats.sql'), 'utf8');
  assert.match(sql, /create or replace function public\.get_ai_embedding_stats/i);
  assert.match(sql, /p\.embedding_voyage is not null/i);
  assert.match(sql, /p\.embedding_gemini is not null/i);
  assert.match(sql, /p\.embedding_f2llm is not null/i);
  assert.match(sql, /revoke all on function public\.get_ai_embedding_stats\(text\) from public, anon, authenticated/i);
});

test('embedding stats return every page, past the 1000 rows of one read', async () => {
  const rows = Array.from({ length: 2_300 }, (_, index) => ({ id: index + 1, numero: index, has_voyage: true }));
  const { client } = createScriptedDatabase(() => ({}));
  client.rpc = (name, args) => {
    assert.deepEqual([name, args], ['get_ai_embedding_stats', { p_manga_slug: 'one-piece' }]);
    return { range: async (from, to) => ({ data: rows.slice(from, to + 1), error: null }) };
  };
  const router = loadWithSupabase('../../src/routes/adminRoutes', { supabaseAdmin: client });
  await withApp((app) => app.use('/api/admin', router), async (url) => {
    const response = await fetch(`${url}/api/admin/ai-models/embedding-stats?manga=one-piece`, { headers: { Authorization: 'Bearer Admin' } });
    const stats = await response.json();
    assert.equal(stats.length, 2_300);
    assert.equal(stats.at(-1).url_image, '/api/pages/2300/image');
  });
});
