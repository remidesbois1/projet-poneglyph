const assert = require('node:assert/strict');
const test = require('node:test');
const sharp = require('sharp');
const { createScriptedDatabase, filterValue } = require('./helpers/scriptedDatabase');
const { loadWithSupabase, withApp } = require('./helpers/routeHarness');

function setup(respond) {
  const { client, calls } = createScriptedDatabase(respond);
  const router = loadWithSupabase('../../src/routes/adminRoutes', { supabaseAdmin: client });
  // Loaded after the harness emptied the module cache: this is the client used by the routes.
  const { r2Client } = require('../src/utils/pageStorage');
  return { calls, r2Client, mount: (app) => app.use('/api/admin', router) };
}

const request = (url, method, path, { role = 'Admin', body } = {}) => fetch(`${url}/api/admin${path}`, {
  method,
  headers: {
    ...(role ? { Authorization: `Bearer ${role}` } : {}),
    ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
  },
  body: body instanceof FormData ? body : JSON.stringify(body),
});

const muteLogs = (t) => ['log', 'warn', 'error'].forEach((level) => t.mock.method(console, level, () => {}));

test('catalog corrections are reserved to admins', async (t) => {
  muteLogs(t);
  const { calls, mount } = setup(() => ({}));
  await withApp(mount, async (url) => {
    for (const [method, path] of [['PATCH', '/tomes/1'], ['PATCH', '/chapitres/1'], ['DELETE', '/tomes/1'], ['DELETE', '/chapitres/1?force=true']]) {
      assert.equal((await request(url, method, path, { role: null })).status, 401);
      assert.equal((await request(url, method, path, { role: 'Modo', body: { titre: 'x' } })).status, 403);
    }
  });
  assert.deepEqual(calls, []);
});

test('a tome or a chapter can be renumbered and renamed, with a clear conflict', async (t) => {
  muteLogs(t);
  const { calls, mount } = setup((call) => {
    if (filterValue(call, 'eq', 'id') === 404) return { data: null };
    if (call.values.numero === 9) return { error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
    return { data: { id: 3, numero: 4, titre: 'Nouveau' } };
  });
  await withApp(mount, async (url) => {
    const updated = await request(url, 'PATCH', '/chapitres/3', { body: { numero: 4, titre: ' Nouveau ' } });
    assert.equal(updated.status, 200);
    assert.deepEqual(await updated.json(), { id: 3, numero: 4, titre: 'Nouveau' });
    assert.deepEqual([calls[0].table, calls[0].values], ['chapitres', { numero: 4, titre: 'Nouveau' }]);

    const conflict = await request(url, 'PATCH', '/tomes/3', { body: { numero: 9 } });
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), { code: 'NUMBER_CONFLICT', error: 'Le tome 9 existe déjà.' });

    assert.equal((await request(url, 'PATCH', '/tomes/404', { body: { numero: 2 } })).status, 404);
    for (const [path, body] of [['/tomes/abc', { numero: 2 }], ['/tomes/3', {}], ['/tomes/3', { numero: 0 }], ['/tomes/3', { manga_id: 2 }]]) {
      assert.equal((await request(url, 'PATCH', path, { body })).status, 400);
    }
  });
});

function deletionDb({ validated, foreignKey = false }) {
  return (call) => {
    if (call.table === 'bulles') return { count: filterValue(call, 'eq', 'statut') ? validated : validated + 2 };
    if (call.table === 'ocr_batch_jobs') return { count: 1 };
    if (call.table === 'pages') {
      return { data: filterValue(call, 'gt', 'id') === 0 ? [{ id: 1, url_image: 'r2://test-pages/a/1.webp' }, { id: 2, url_image: 'r2://test-pages/a/2.webp' }] : [] };
    }
    if (call.op === 'delete') return foreignKey ? { error: { code: '23503', message: 'violates foreign key' } } : { data: { id: 5 } };
    return { data: { id: 5, numero: 50, titre: 'Test' } };
  };
}

test('a chapter with validated bubbles is only deleted when forced, and its images are reported', async (t) => {
  muteLogs(t);
  const { calls, r2Client, mount } = setup(deletionDb({ validated: 12 }));
  const send = t.mock.method(r2Client, 'send', async () => { throw new Error('R2 must not be touched'); });
  await withApp(mount, async (url) => {
    const refused = await request(url, 'DELETE', '/chapitres/5');
    assert.equal(refused.status, 409);
    const { code, validatedBubbles } = await refused.json();
    assert.deepEqual({ code, validatedBubbles }, { code: 'HAS_VALIDATED_BUBBLES', validatedBubbles: 12 });
    assert.ok(calls.every((call) => call.op === 'select'));

    const forced = await request(url, 'DELETE', '/chapitres/5?force=true');
    assert.equal(forced.status, 200);
    assert.deepEqual(await forced.json(), { deletedPages: 2, deletedBubbles: 14, deletedOcrBatches: 1, orphanKeys: ['a/1.webp', 'a/2.webp'] });
    assert.deepEqual(calls.filter((call) => call.op === 'delete').map((call) => [call.table, call.filters[0]]), [['chapitres', ['eq', 'id', 5]]]);
  });
  assert.equal(send.mock.callCount(), 0);
});

test('a tome still used by an OCR batch answers 409, not 500', async (t) => {
  muteLogs(t);
  const { mount } = setup(deletionDb({ validated: 0, foreignKey: true }));
  await withApp(mount, async (url) => {
    const response = await request(url, 'DELETE', '/tomes/5');
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'IN_USE');
  });
});

const chapter = (numero, extra = {}) => ({
  numero,
  titre: `Chapitre ${numero}`,
  pages: [{ numero_page: 1, url_image: `r2://test-pages/_tome-imports/x/${numero}/1.webp` }],
  ...extra,
});

test('a failed page insertion removes the empty chapter and the same request can be sent again', async (t) => {
  muteLogs(t);
  let failPages = true;
  const chapters = new Map();
  const { mount } = setup((call) => {
    if (call.table === 'tomes') return { data: { id: 1 } };
    if (call.table === 'pages') return failPages ? { error: { code: '57014', message: 'internal timeout' } } : {};
    if (call.op === 'insert') {
      chapters.set(call.values.numero, 70);
      return { data: { id: 70 } };
    }
    if (call.op === 'delete') chapters.clear();
    return {};
  });
  await withApp(mount, async (url) => {
    const body = { tome_id: 1, chapters: [chapter(50)] };
    const failed = await request(url, 'POST', '/tomes/batch-pages', { body });
    assert.equal(failed.status, 500);
    const failure = await failed.json();
    assert.equal(failure.code, 'BATCH_INTERRUPTED');
    assert.equal(failure.results[0].code, 'CREATION_FAILED');
    assert.doesNotMatch(JSON.stringify(failure), /internal timeout/);
    assert.equal(chapters.size, 0);

    failPages = false;
    const retried = await request(url, 'POST', '/tomes/batch-pages', { body });
    assert.equal(retried.status, 201);
    assert.deepEqual((await retried.json()).results, [{ numero: 50, id: 70, pages: 1 }]);
  });
});

test('an empty chapter left by an interrupted import is resumed, a filled one is never touched', async (t) => {
  muteLogs(t);
  const existing = { 50: { id: 80, pages: [{ count: 0 }] }, 51: { id: 81, pages: [{ count: 20 }] } };
  const { calls, mount } = setup((call) => {
    if (call.table === 'tomes') return { data: { id: 1 } };
    if (call.table === 'chapitres' && call.op === 'insert') return { error: { code: '23505', message: 'duplicate' } };
    if (call.table === 'chapitres' && call.op === 'select') return { data: existing[filterValue(call, 'eq', 'numero')] };
    return {};
  });
  await withApp(mount, async (url) => {
    const response = await request(url, 'POST', '/tomes/batch-pages', { body: { tome_id: 1, chapters: [chapter(50), chapter(51)] } });
    assert.equal(response.status, 201);
    const { results } = await response.json();
    assert.deepEqual(results[0], { numero: 50, id: 80, pages: 1, resumed: true });
    assert.equal(results[1].code, 'CHAPTER_EXISTS');
    const inserts = calls.filter((call) => call.table === 'pages');
    assert.deepEqual(inserts.map((call) => call.values[0].id_chapitre), [80]);

    const onlyExisting = await request(url, 'POST', '/tomes/batch-pages', { body: { tome_id: 1, chapters: [chapter(51)] } });
    assert.equal(onlyExisting.status, 409);
    assert.equal((await onlyExisting.json()).code, 'CHAPTERS_EXIST');
  });
});

test('pages inserted by a concurrent request are never rolled back', async (t) => {
  muteLogs(t);
  const { calls, mount } = setup((call) => {
    if (call.table === 'pages') return { error: { code: '23505', message: 'duplicate' } };
    return { data: { id: 90 } };
  });
  await withApp(mount, async (url) => {
    const response = await request(url, 'POST', '/tomes/batch-pages', { body: { tome_id: 1, chapters: [chapter(50)] } });
    assert.equal(response.status, 409);
  });
  assert.ok(calls.every((call) => call.op !== 'delete'));
});

test('batch creation refuses empty chapters, duplicates and images outside the private bucket', async (t) => {
  muteLogs(t);
  const { calls, mount } = setup(() => ({}));
  await withApp(mount, async (url) => {
    const foreign = [{ numero_page: 1, url_image: 'https://evil.example/1.webp' }];
    const twice = [...chapter(1).pages, { numero_page: 1, url_image: 'r2://test-pages/other.webp' }];
    for (const chapters of [[], [chapter(1, { pages: [] })], [chapter(1), chapter(1)], [chapter(1, { pages: foreign })], [chapter(1, { pages: twice })]]) {
      assert.equal((await request(url, 'POST', '/tomes/batch-pages', { body: { tome_id: 1, chapters } })).status, 400);
    }
  });
  assert.deepEqual(calls, []);
});

function pageForm(image, fields) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append('file', new Blob([image]), 'page.webp');
  return form;
}

test('a page upload never replaces an existing image and stays inside its import', async (t) => {
  muteLogs(t);
  const { r2Client, mount } = setup(() => ({}));
  const stored = new Map();
  t.mock.method(r2Client, 'send', async ({ constructor, input }) => {
    if (constructor.name === 'HeadObjectCommand') return { Metadata: stored.get(input.Key) };
    assert.equal(input.IfNoneMatch, '*');
    if (stored.has(input.Key)) throw Object.assign(new Error('exists'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
    stored.set(input.Key, input.Metadata);
    return {};
  });
  const [first, second] = await Promise.all(['#f00', '#0f0'].map((background) => (
    sharp({ create: { width: 8, height: 8, channels: 3, background } }).webp().toBuffer()
  )));
  const importId = '3f0c1c52-7f0e-4c0e-9d59-0f7c1f2a6b11';
  const key = 'tome-1/chapitre-50/1.webp';
  await withApp(mount, async (url) => {
    const upload = (image, fields) => request(url, 'POST', '/upload/page', { body: pageForm(image, fields) });
    const expected = `r2://test-pages/_tome-imports/${importId}/${key}`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await upload(first, { key, import_id: importId });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).url, expected);
    }
    const conflict = await upload(second, { key, import_id: importId });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, 'PAGE_KEY_EXISTS');

    // An older client sends only its predictable key: another import gets another prefix.
    const other = await (await upload(second, { key })).json();
    assert.match(other.url, /^r2:\/\/test-pages\/_tome-imports\/[0-9a-f-]{36}\/tome-1\/chapitre-50\/1\.webp$/);
    assert.notEqual(other.url, expected);

    assert.equal((await upload(first, { key: '../../escape.webp', import_id: importId })).status, 400);
    assert.equal((await upload(Buffer.from('<html>'), { key })).status, 415);
  });
  assert.equal(stored.size, 2);
});

test('admin routes hide internal messages and tell a missing row from a failure', async (t) => {
  muteLogs(t);
  let error = null;
  const { mount } = setup(() => ({ data: null, error }));
  await withApp(mount, async (url) => {
    assert.equal((await request(url, 'PATCH', '/mangas/7/toggle')).status, 404);
    assert.equal((await request(url, 'PATCH', '/mangas/abc/toggle')).status, 400);
    assert.equal((await request(url, 'GET', '/covers?manga=one-piece')).status, 404);
    assert.equal((await request(url, 'POST', '/banned-ips', { body: { ip: 'not-an-ip' } })).status, 400);
    error = { code: '42P01', message: 'relation "secret_table" does not exist' };
    for (const [method, path] of [['GET', '/mangas/all'], ['PATCH', '/mangas/7/toggle'], ['GET', '/hierarchy']]) {
      const response = await request(url, method, path);
      assert.equal(response.status, 500);
      assert.doesNotMatch(await response.text(), /secret_table/);
    }
  });
});

test('a cover must be a real bounded image and keeps the detected format', async (t) => {
  muteLogs(t);
  const { calls, r2Client, mount } = setup((call) => (call.op === 'select' ? { data: { cover_url: null } } : {}));
  const objects = [];
  t.mock.method(r2Client, 'send', async (command) => { objects.push(command.input); return {}; });
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).png().toBuffer();
  await withApp(mount, async (url) => {
    const upload = (content, name, fields = { type: 'tome', id: '3' }) => {
      const form = new FormData();
      for (const [field, value] of Object.entries(fields)) form.append(field, value);
      form.append('cover', new Blob([content]), name);
      return request(url, 'POST', '/covers', { body: form });
    };
    assert.equal((await upload('<script>alert(1)</script>', 'cover.html')).status, 415);
    assert.equal((await upload('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', 'cover.svg')).status, 415);
    assert.equal((await upload(Buffer.alloc(10 * 1024 * 1024 + 1), 'cover.png')).status, 413);
    assert.equal((await upload(png, 'cover.png', { type: 'page', id: '3' })).status, 400);
    assert.equal((await upload(png, 'cover.png', { type: 'tome', id: '../3' })).status, 400);
    assert.deepEqual(objects, []);

    const response = await upload(png, 'cover.html');
    assert.equal(response.status, 200);
    assert.equal(objects[0].ContentType, 'image/png');
    assert.match(objects[0].Key, /^covers\/tome-3-\d+\.png$/);
    assert.equal(calls.at(-1).values.cover_url, `https://media.example.test/${objects[0].Key}`);
  });
});
