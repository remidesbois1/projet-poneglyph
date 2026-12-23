const assert = require('node:assert/strict');
const test = require('node:test');
const { reembedPages } = require('../scripts/reembed_pages');
const { runBackfill } = require('../scripts/lib/backfillCli');
const { EMBEDDING_PROVIDERS } = require('../src/services/pageEmbeddings');
const { createScriptedDatabase, filterValue } = require('./helpers/scriptedDatabase');

const PAGE = {
  id: 4,
  description: { content: 'x'.repeat(700), metadata: { arc: '', characters: [] } },
  url_image: 'r2://test-pages/4.webp',
  description_model: 'gpt-6-astra',
  description_prompt_version: 2,
  description_generated_at: '2026-10-01T12:00:00.123456+00:00',
  bulles: [],
};

function setup({ versionColumn = true } = {}) {
  return createScriptedDatabase((call) => {
    if (call.columns === 'embedding_text_version') {
      return versionColumn ? { data: [] } : { error: { code: '42703', message: 'column pages.embedding_text_version does not exist' } };
    }
    if (call.op === 'update') return { data: { id: PAGE.id } };
    return { data: filterValue(call, 'gt', 'id') < PAGE.id ? [PAGE] : [] };
  });
}

test('the default run only estimates the cost, even before the migration', async (t) => {
  const generate = t.mock.method(EMBEDDING_PROVIDERS.voyage, 'generate', async () => { throw new Error('must not be paid'); });
  for (const versionColumn of [true, false]) {
    const { client, calls } = setup({ versionColumn });
    const result = await reembedPages([], { db: client, log: () => {} });
    assert.equal(result.pages, 1);
    assert.equal(result.tokens, 200);
    assert.ok(result.totalUsd > 0);
    assert.ok(calls.every((call) => call.op === 'select'));
  }
  assert.equal(generate.mock.callCount(), 0);
});

test('--apply replaces both vectors in one update and keeps the Astra provenance', async (t) => {
  t.mock.method(EMBEDDING_PROVIDERS.voyage, 'generate', async () => Array(1024).fill(0.1));
  t.mock.method(EMBEDDING_PROVIDERS.gemini, 'generate', async () => Array(3072).fill(0.2));
  const { client, calls } = setup();
  const counts = await reembedPages(['--apply', '--limit', '10', '--manga', 'one-piece'], { db: client, log: () => {} });
  assert.deepEqual(counts, { processed: 1, skipped: 0, failed: 0 });
  const updates = calls.filter((call) => call.op === 'update');
  assert.equal(updates.length, 1);
  const { values, filters } = updates[0];
  assert.equal(values.embedding_voyage.length, 1024);
  assert.equal(values.embedding_gemini.length, 3072);
  assert.equal(values.embedding_text_version, 2);
  assert.equal(values.description_model, 'gpt-6-astra');
  // The provenance trigger clears the marker when this timestamp does not move.
  assert.equal(values.description_generated_at, '2026-10-01T12:00:00.124Z');
  assert.ok(filters.some(([name, expression]) => name === 'or' && expression.includes('embedding_text_version.lt.2')));
});

test('--apply writes nothing when a provider fails or when the version cannot be recorded', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(EMBEDDING_PROVIDERS.voyage, 'generate', async () => Array(1024).fill(0.1));
  t.mock.method(EMBEDDING_PROVIDERS.gemini, 'generate', async () => { throw new Error('refused'); });
  const failing = setup();
  assert.deepEqual(await reembedPages(['--apply'], { db: failing.client, log: () => {} }), { processed: 0, skipped: 0, failed: 1 });
  assert.ok(failing.calls.every((call) => call.op !== 'update'));
  await assert.rejects(reembedPages(['--apply'], { db: setup({ versionColumn: false }).client, log: () => {} }), /embedding_text_version/);
  await assert.rejects(reembedPages(['--apply', '--limit', '0'], { db: setup().client, log: () => {} }), /--limit/);
});

test('the Voyage backfill selects missing vectors only, unless it is forced', async (t) => {
  t.mock.method(console, 'log', () => {});
  const filters = [];
  const query = { is: (...args) => filters.push(['is', ...args]), not: (...args) => filters.push(['not', ...args]) };
  const embed = async ({ where }) => { where(query); return { processed: 0, skipped: 0, failed: 0 }; };
  await runBackfill('voyage', [], { embed, count: async () => 0 });
  await runBackfill('voyage', ['--force'], { embed, count: async () => 0 });
  assert.deepEqual(filters, [['is', 'embedding_voyage', null], ['not', 'description', 'is', null]]);
});
