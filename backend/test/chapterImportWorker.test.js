const assert = require('node:assert/strict');
const test = require('node:test');
const { createChapterImportWorker, normalizeFailure, startChapterImportWorker, wakeChapterImportWorker } = require('../src/jobs/chapterImportWorker');
const { createChapterImportRepository } = require('../src/services/chapterImportRepository');
const { createScriptedDatabase, filterValue } = require('./helpers/scriptedDatabase');

const JOB = { id: 'job-1', created_by: 'admin-1', status: 'processing', attempt_count: 5 };
const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await new Promise(setImmediate); };

function createRepository(overrides = {}) {
  return {
    reapStale: async () => 0,
    listCleanupJobs: async () => [],
    claim: async () => null,
    get: async () => JOB,
    markSourceDeleted: async () => {},
    ...overrides,
  };
}

test('without the import schema, the worker reports it once and polls once a minute', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const warn = t.mock.method(console, 'warn', () => {});
  const error = t.mock.method(console, 'error', () => {});
  let polls = 0;
  const worker = startChapterImportWorker({
    storage: {},
    repository: createRepository({
      reapStale: async () => { polls += 1; throw { code: 'PGRST202', message: 'Could not find the function' }; },
    }),
  });
  t.mock.timers.tick(0);
  await settle();
  assert.equal(polls, 1);
  t.mock.timers.tick(59_000);
  await settle();
  assert.equal(polls, 1);
  for (let minute = 0; minute < 3; minute += 1) {
    t.mock.timers.tick(60_000);
    await settle();
  }
  assert.equal(polls, 4);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /2026-08-01_add_resumable_chapter_imports\.sql/);
  // Node 22 also prints its MockTimers experimental warning through console.error.
  assert.deepEqual(error.mock.calls.filter(({ arguments: [line] }) => String(line).includes('chapter_import')), []);
  await worker.stop();
});

test('an idle worker spaces its polls, cleans once a minute and wakes up for a new import', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let claims = 0;
  let cleanups = 0;
  const worker = startChapterImportWorker({
    storage: {},
    repository: createRepository({
      reapStale: async () => { cleanups += 1; },
      claim: async () => { claims += 1; return null; },
    }),
  });
  for (let second = 0; second < 60; second += 1) {
    t.mock.timers.tick(second === 0 ? 0 : 1_000);
    await settle();
  }
  assert.ok(claims >= 4 && claims <= 8, `${claims} polls in one minute`);
  assert.equal(cleanups, 1);
  const before = claims;
  wakeChapterImportWorker();
  t.mock.timers.tick(0);
  await settle();
  assert.equal(claims, before + 1);
  await worker.stop();
});

test('a cancelled import is cleaned and not reported as failed', async (t) => {
  t.mock.method(console, 'error', () => {});
  const removed = [];
  const worker = createChapterImportWorker({
    storage: {
      downloadSource: async () => { throw { code: '55000', message: 'Le bail du worker n’est plus valide.' }; },
      deleteImportPrefix: async (job) => { removed.push(job.id); },
    },
    repository: createRepository({
      claim: async () => JOB,
      get: async () => ({ ...JOB, status: 'cancelled' }),
      fail: async () => { throw new Error('the lease is gone'); },
    }),
  });
  assert.equal((await worker.runOnce()).status, 'cancelled');
  assert.deepEqual(removed, ['job-1']);
});

test('an unexpected failure is stored without its technical message', () => {
  const failure = normalizeFailure(new Error('connect ECONNREFUSED 10.0.0.4:5432'));
  assert.equal(failure.retryable, true);
  assert.doesNotMatch(failure.message, /10\.0\.0\.4/);
});

test('cancelling and releasing only touch jobs that are still owned and active', async () => {
  const { client, calls } = createScriptedDatabase(() => ({ data: { id: 'job-1', status: 'cancelled' } }));
  const repository = createChapterImportRepository({ client });
  await repository.cancel('job-1', 'admin-1');
  await repository.failReception('job-1', 'admin-1');
  await repository.release(JOB, 'worker-1');
  const [cancel, fail, release] = calls;
  assert.deepEqual(filterValue(cancel, 'in', 'status'), ['receiving', 'queued', 'processing']);
  assert.equal(filterValue(cancel, 'eq', 'created_by'), 'admin-1');
  assert.deepEqual(filterValue(fail, 'in', 'status'), ['receiving']);
  assert.equal(fail.values.status, 'failed');
  assert.equal(filterValue(release, 'eq', 'lease_owner'), 'worker-1');
  assert.deepEqual([release.values.status, release.values.attempt_count], ['queued', 4]);
});
