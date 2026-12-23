const assert = require('node:assert/strict');
const test = require('node:test');
const { createBackfillManager, embedPages } = require('../src/jobs/embeddingBackfill');
const { EMBEDDING_PROVIDERS, savePageVectors } = require('../src/services/pageEmbeddings');
const { createScriptedDatabase, filterValue } = require('./helpers/scriptedDatabase');

const MISSING_VERSION = { code: 'PGRST204', message: "Could not find the 'embedding_text_version' column of 'pages' in the schema cache" };
const voyage = () => Array(1024).fill(0.1);
const gemini = () => Array(3072).fill(0.2);
const isMissingVoyage = (query) => query.is('embedding_voyage', null);

function pagesDb(ids, update = () => ({ data: { id: 1 } })) {
  return createScriptedDatabase((call) => {
    if (call.op === 'update') return update(call);
    const after = filterValue(call, 'gt', 'id');
    const size = call.filters.find(([name]) => name === 'limit')[1];
    return { data: ids.filter((id) => id > after).slice(0, size).map((id) => ({ id, description: { content: `Page ${id}` }, bulles: [] })) };
  });
}

test('a backfill reads past every batch and only fills vectors that are still missing', async (t) => {
  const texts = [];
  t.mock.method(EMBEDDING_PROVIDERS.voyage, 'generate', async (text) => { texts.push(text); return voyage(); });
  const { client, calls } = pagesDb([1, 2, 5, 8, 9]);
  const counts = await embedPages({ db: client, providers: ['voyage'], where: isMissingVoyage, batchSize: 2 });
  assert.deepEqual(counts, { processed: 5, skipped: 0, failed: 0 });
  assert.deepEqual(texts, ['Page 1', 'Page 2', 'Page 5', 'Page 8', 'Page 9']);
  const vectorWrites = calls.filter((call) => call.op === 'update' && call.values.embedding_voyage);
  assert.equal(vectorWrites.length, 5);
  assert.ok(vectorWrites.every((call) => filterValue(call, 'is', 'embedding_voyage') === null));
});

test('a permanently failing write is never retried forever', async (t) => {
  t.mock.method(console, 'error', () => {});
  const generate = t.mock.method(EMBEDDING_PROVIDERS.voyage, 'generate', async () => voyage());
  const { client } = pagesDb(Array.from({ length: 50 }, (_, index) => index + 1), () => ({ error: { code: '57014', message: 'timeout' } }));
  await assert.rejects(embedPages({ db: client, providers: ['voyage'], where: isMissingVoyage }), { code: 'TOO_MANY_FAILURES' });
  assert.equal(generate.mock.callCount(), 5);
});

test('a quota error is retried once the provider accepts again', async (t) => {
  let calls = 0;
  t.mock.method(EMBEDDING_PROVIDERS.voyage, 'generate', async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error('quota'), { response: { status: 429 } });
    return voyage();
  });
  const { client } = pagesDb([1]);
  const counts = await embedPages({ db: client, providers: ['voyage'], where: isMissingVoyage, retryDelays: [1] });
  assert.deepEqual(counts, { processed: 1, skipped: 0, failed: 0 });
});

test('both vectors mark the page current, and the write still works before the version migration', async () => {
  const vectors = { embedding_voyage: voyage(), embedding_gemini: gemini() };
  const migrated = createScriptedDatabase(() => ({ data: { id: 7 } }));
  assert.equal(await savePageVectors(migrated.client, 7, vectors), true);
  assert.deepEqual(migrated.calls.map((call) => call.values.embedding_text_version), [2]);

  const legacy = createScriptedDatabase((call) => ('embedding_text_version' in call.values ? { error: MISSING_VERSION } : { data: { id: 7 } }));
  assert.equal(await savePageVectors(legacy.client, 7, vectors), true);
  assert.deepEqual(legacy.calls.at(-1).values, vectors);
});

test('one vector alone marks the page current only when no older vector stays beside it', async () => {
  const { client, calls } = createScriptedDatabase(() => ({ data: { id: 7 } }));
  await savePageVectors(client, 7, { embedding_gemini: gemini() });
  assert.equal('embedding_text_version' in calls[0].values, false);
  assert.deepEqual(calls[1].values, { embedding_text_version: 2 });
  assert.equal(filterValue(calls[1], 'is', 'embedding_voyage'), null);
});

test('a new description with a missing vector hands the page back to the re-embedding script', async () => {
  const { client, calls } = createScriptedDatabase(() => ({ data: { id: 7 } }));
  await savePageVectors(client, 7, { embedding_voyage: voyage() }, { description: { content: 'x' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].values.embedding_text_version, null);
  assert.equal('embedding_gemini' in calls[0].values, false);
});

test('one backfill runs per provider, reports its progress and stops on request', async () => {
  let release;
  const embed = ({ signal, onProgress }) => new Promise((resolve) => {
    onProgress({ processed: 3, skipped: 1, failed: 0 });
    release = resolve;
    if (signal.aborted) resolve();
    signal.addEventListener('abort', () => resolve());
  });
  const manager = createBackfillManager({ db: {}, embed, count: async () => 12 });
  assert.equal(manager.describe('voyage').status, 'idle');
  assert.equal(manager.start('voyage', 'one-piece'), true);
  assert.equal(manager.start('voyage'), false);
  assert.equal(manager.start('gemini'), true);
  await new Promise(setImmediate);
  const { startedAt, ...running } = manager.describe('voyage');
  assert.ok(startedAt);
  assert.deepEqual(running, { provider: 'voyage', status: 'running', manga: 'one-piece', processed: 3, total: 12, skipped: 1, failed: 0, finishedAt: null, error: null });

  release();
  await new Promise(setImmediate);
  assert.equal(manager.stop('voyage'), true);
  await manager.stopAll();
  assert.deepEqual(manager.list().map((run) => run.status), ['stopped', 'completed', 'idle']);
  assert.equal(manager.stop('voyage'), false);
  assert.equal(manager.start('voyage'), true);
  await manager.stopAll();
});

test('stopping aborts the provider call in progress and writes nothing', async (t) => {
  const controller = new AbortController();
  t.mock.method(EMBEDDING_PROVIDERS.voyage, 'generate', (_text, _image, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
    controller.abort();
  }));
  const { client, calls } = pagesDb([1, 2]);
  const counts = await embedPages({ db: client, providers: ['voyage'], where: isMissingVoyage, signal: controller.signal });
  assert.deepEqual(counts, { processed: 0, skipped: 0, failed: 0 });
  assert.ok(calls.every((call) => call.op === 'select'));
});
