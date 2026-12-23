const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { ChapterImportError } = require('../src/services/chapterImportArchive');
const { createChapterImportHandlers, mapChapterImportError } = require('../src/routes/chapterImportRoutes');

const JOB_ID = '11111111-1111-4111-8111-111111111111';

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

async function withUploadFile(callback) {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'chapter-route-test-'));
  const filePath = path.join(directory, 'chapter.cbz');
  await fs.promises.writeFile(filePath, 'fixture');
  try {
    return await callback(filePath);
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true });
  }
}

function createRequest(filePath) {
  return {
    file: { path: filePath },
    user: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    validated: { body: { tome_id: 12, numero: 34, titre: 'A chapter' } },
    get(name) {
      return name === 'Idempotency-Key' ? 'client-key-1234' : undefined;
    },
  };
}

test('chapter reception stages the source before queueing and returns an opaque job', async () => {
  await withUploadFile(async (filePath) => {
    const events = [];
    const receiving = {
      id: JOB_ID,
      status: 'receiving',
      archive_bucket: 'private-pages',
      archive_key: `_chapter-imports/${JOB_ID}/source.cbz`,
      archive_sha256: 'a'.repeat(64),
      total_pages: 2,
      processed_pages: 0,
    };
    const repository = {
      async begin(input) {
        events.push(['begin', input]);
        return receiving;
      },
      async queue(id, actorId) {
        events.push(['queue', id, actorId]);
        return { ...receiving, status: 'queued' };
      },
    };
    const storage = {
      bucket: 'private-pages',
      async uploadSource(source, job) {
        assert.equal(await fs.promises.readFile(source, 'utf8'), 'fixture');
        events.push(['upload', job.id]);
      },
    };
    const handlers = createChapterImportHandlers({
      repository,
      storage,
      inspectArchive: async () => ({ archiveBytes: 7, totalEntries: 2, totalPages: 2 }),
      calculateHash: async () => 'a'.repeat(64),
    });
    const response = createResponse();

    await handlers.create(createRequest(filePath), response);

    assert.equal(response.statusCode, 202);
    assert.equal(response.body.job.status, 'queued');
    assert.equal(response.body.status_url, `/admin/chapter-imports/${JOB_ID}`);
    assert.equal('archive_bucket' in response.body.job, false);
    assert.deepEqual(events.map(([event]) => event), ['begin', 'upload', 'queue']);
    assert.equal(events[0][1].idempotencyKey, 'client-key-1234');
    assert.equal(fs.existsSync(filePath), false);
  });
});

test('completed idempotent replays do not upload or enqueue the archive again', async () => {
  await withUploadFile(async (filePath) => {
    let writes = 0;
    const completed = {
      id: JOB_ID,
      status: 'completed',
      total_pages: 2,
      processed_pages: 2,
      chapter_id: 99,
    };
    const handlers = createChapterImportHandlers({
      repository: {
        begin: async () => completed,
        queue: async () => { throw new Error('must not queue'); },
      },
      storage: {
        bucket: 'private-pages',
        uploadSource: async () => { writes += 1; },
      },
      inspectArchive: async () => ({ archiveBytes: 7, totalEntries: 2, totalPages: 2 }),
      calculateHash: async () => 'a'.repeat(64),
    });
    const response = createResponse();

    await handlers.create(createRequest(filePath), response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.job.chapter_id, 99);
    assert.equal(writes, 0);
    assert.equal(fs.existsSync(filePath), false);
  });
});

test('archive validation errors return their bounded status and always remove the upload', async () => {
  await withUploadFile(async (filePath) => {
    const handlers = createChapterImportHandlers({
      repository: {},
      storage: { bucket: 'private-pages' },
      inspectArchive: async () => {
        throw new ChapterImportError('INVALID_ZIP_SIGNATURE', 'Archive forgée.', { statusCode: 415 });
      },
      calculateHash: async () => 'a'.repeat(64),
    });
    const response = createResponse();

    await handlers.create(createRequest(filePath), response);

    assert.equal(response.statusCode, 415);
    assert.deepEqual(response.body, { code: 'INVALID_ZIP_SIGNATURE', error: 'Archive forgée.' });
    assert.equal(fs.existsSync(filePath), false);
  });
});

const RECEIVING_JOB = { id: JOB_ID, status: 'receiving', archive_bucket: 'private-pages', archive_key: 'source.cbz' };

function createHandlers(repository, storage = {}) {
  return createChapterImportHandlers({
    repository,
    storage: { bucket: 'private-pages', uploadSource: async () => {}, ...storage },
    inspectArchive: async () => ({ archiveBytes: 7, totalEntries: 2, totalPages: 2 }),
    calculateHash: async () => 'a'.repeat(64),
    wakeWorker: () => {},
  });
}

test('a failed storage upload frees the chapter at once', async (t) => {
  t.mock.method(console, 'error', () => {});
  await withUploadFile(async (filePath) => {
    const closed = [];
    const handlers = createHandlers({
      begin: async () => RECEIVING_JOB,
      failReception: async (...args) => { closed.push(args); },
      queue: async () => { throw new Error('must not queue'); },
    }, { uploadSource: async () => { throw new Error('R2 host unreachable'); } });
    const response = createResponse();
    await handlers.create(createRequest(filePath), response);
    assert.equal(response.statusCode, 500);
    assert.doesNotMatch(JSON.stringify(response.body), /unreachable/);
    assert.deepEqual(closed, [[JOB_ID, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']]);
  });
});

test('an import blocked by an active one returns it, so that it can be cancelled', async () => {
  await withUploadFile(async (filePath) => {
    const handlers = createHandlers({
      begin: async () => { throw { code: '23505', message: 'Un import est déjà actif pour ce chapitre.' }; },
      findActive: async (search) => {
        assert.equal(search.chapterNumber, 34);
        return RECEIVING_JOB;
      },
    });
    const response = createResponse();
    await handlers.create(createRequest(filePath), response);
    assert.equal(response.statusCode, 409);
    assert.equal(response.body.code, 'IMPORT_ALREADY_ACTIVE');
    assert.equal(response.body.job.id, JOB_ID);
    assert.equal('archive_key' in response.body.job, false);
  });
});

test('without an idempotency header, a failed import does not block a new attempt', async () => {
  await withUploadFile(async (filePath) => {
    const keys = [];
    const handlers = createHandlers({
      begin: async ({ idempotencyKey }) => {
        keys.push(idempotencyKey);
        return keys.length === 1 ? { ...RECEIVING_JOB, status: 'failed' } : RECEIVING_JOB;
      },
      queue: async () => ({ ...RECEIVING_JOB, status: 'queued' }),
    });
    const response = createResponse();
    await handlers.create({ ...createRequest(filePath), get: () => undefined }, response);
    assert.equal(response.statusCode, 202);
    assert.equal(new Set(keys).size, 2);
    assert.ok(keys.every((key) => key.length <= 128));
  });
});

test('an active import can be cancelled, a finished one cannot', async (t) => {
  t.mock.method(console, 'log', () => {});
  const request = { params: { id: JOB_ID }, user: { id: 'admin' } };
  const cancelled = createResponse();
  await createHandlers({ cancel: async () => ({ ...RECEIVING_JOB, status: 'cancelled' }) }).cancel(request, cancelled);
  assert.deepEqual([cancelled.statusCode, cancelled.body.job.status], [200, 'cancelled']);

  for (const [job, status] of [[{ ...RECEIVING_JOB, status: 'completed' }, 409], [null, 404]]) {
    const response = createResponse();
    await createHandlers({ cancel: async () => null, get: async () => job }).cancel(request, response);
    assert.equal(response.statusCode, status);
  }
  const invalid = createResponse();
  await createHandlers({}).cancel({ ...request, params: { id: '1' } }, invalid);
  assert.equal(invalid.statusCode, 400);
});

test('imports answer 503 with a clear message while their SQL migration is not applied', async () => {
  for (const code of ['PGRST202', 'PGRST205']) {
    const missing = async () => { throw { code, message: 'Could not find the function public.begin_chapter_import' }; };
    const handlers = createHandlers({ begin: missing, get: missing, cancel: missing });
    const params = { params: { id: JOB_ID }, user: { id: 'admin' } };
    const responses = [createResponse(), createResponse(), createResponse()];
    await withUploadFile((filePath) => handlers.create(createRequest(filePath), responses[0]));
    await handlers.get(params, responses[1]);
    await handlers.cancel(params, responses[2]);
    for (const response of responses) {
      assert.equal(response.statusCode, 503);
      assert.equal(response.body.code, 'CHAPTER_IMPORT_UNAVAILABLE');
      assert.match(response.body.error, /pas encore activé/);
      assert.doesNotMatch(response.body.error, /begin_chapter_import/);
    }
  }
});

test('raw database messages never reach the client', () => {
  assert.equal(mapChapterImportError({ code: 'P0002', message: 'Tome introuvable.' }).message, 'Tome introuvable.');
  for (const error of [
    { code: '23505', message: 'duplicate key value violates unique constraint "secret_idx"' },
    { code: '42501', message: 'permission denied for table secret' },
    { code: 'XX000', message: 'secret' },
  ]) {
    assert.doesNotMatch(mapChapterImportError(error).message, /secret/);
  }
});
