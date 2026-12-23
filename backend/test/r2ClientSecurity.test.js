const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const sharp = require('sharp');
const { buildApp, serve, stubDatabase } = require('./helpers/routeHarness');

const createImage = () => sharp({ create: { width: 120, height: 90, channels: 3, background: 'white' } }).png().toBuffer();

/** S3-compatible storage recording its requests. `respond` may take over a request. */
async function startStorage(t, { objects = {}, respond } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://storage');
    requests.push(`${req.method} ${pathname}`);
    if (respond?.(req, res)) return;
    req.resume().on('end', () => {
      if (req.method === 'PUT') return res.setHeader('ETag', '"1"').end();
      const object = objects[pathname];
      if (!object) return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': object.length });
      res.end(req.method === 'HEAD' ? undefined : object);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const previousEndpoint = process.env.R2_ENDPOINT;
  process.env.R2_ENDPOINT = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    process.env.R2_ENDPOINT = previousEndpoint;
    server.closeAllConnections();
    server.close();
  });
  return { requests, origin: process.env.R2_ENDPOINT };
}

function silence(t) {
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
}

test('every R2 client names the bucket in the path of the configured endpoint', async (t) => {
  silence(t);
  const image = await createImage();
  const { requests } = await startStorage(t, { objects: { '/test-pages/a/1.png': image, '/test-public/a/1.png': image } });
  buildApp();

  const { readPageImage } = require('../src/utils/pageStorage');
  assert.deepEqual((await readPageImage('r2://test-pages/a/1.png')).buffer, image);

  const archive = path.join(os.tmpdir(), `r2-client-${process.pid}.cbz`);
  await fs.writeFile(archive, 'archive');
  t.after(() => fs.rm(archive, { force: true }));
  const { createChapterImportStorage } = require('../src/services/chapterImportStorage');
  await createChapterImportStorage().uploadSource(archive, { id: 'job', archive_key: 'job/source.cbz', archive_sha256: 'hash' });

  const { migratePage } = require('../scripts/migrate_pages_to_private_r2');
  await migratePage({ id: 1, url_image: 'https://media.example.test/a/1.png' }, 'test-pages', { apply: false, log() {} });

  assert.deepEqual(requests, ['GET /test-pages/a/1.png', 'PUT /test-pages/job/source.cbz', 'HEAD /test-public/a/1.png']);
});

test('a page read is abandoned, connection included, when the storage does not answer', async (t) => {
  let closed;
  const connectionClosed = new Promise((resolve) => { closed = resolve; });
  await startStorage(t, { respond: (req) => { req.socket.once('close', closed); return true; } });
  buildApp();
  const { readPageImage } = require('../src/utils/pageStorage');
  await assert.rejects(readPageImage('r2://test-pages/slow.png', { timeoutMs: 100 }), { code: 'PAGE_IMAGE_TIMEOUT' });
  await connectionClosed;
});

test('an uploaded page is checked before it reaches the private bucket', async (t) => {
  silence(t);
  const { requests } = await startStorage(t);
  const image = await createImage();
  await serve(buildApp(), async (origin) => {
    const upload = (key, content) => {
      const form = new FormData();
      form.set('key', key);
      form.set('file', new Blob([content], { type: 'image/png' }), 'page.png');
      return fetch(`${origin}/api/admin/upload/page`, { method: 'POST', body: form, headers: { authorization: 'Bearer Admin' } });
    };
    assert.equal((await upload('../../other/1.png', image)).status, 400);
    assert.equal((await upload('tome/1.png', 'not an image')).status, 415);
    assert.deepEqual(requests.filter((request) => request.startsWith('PUT')), []);

    const accepted = await upload('tome/1.png', image);
    const { url } = await accepted.json();
    assert.equal(accepted.status, 200);
    assert.match(url, /^r2:\/\/test-pages\/.*tome\/1\.png$/);
    assert.ok(requests.includes(`PUT ${url.replace('r2:/', '')}`));
  });
});

test('a bubble crop only reads the private bucket and stays private', async (t) => {
  silence(t);
  const image = await createImage();
  const { origin: storageOrigin, requests } = await startStorage(t, { objects: { '/test-pages/a/1.png': image } });
  let reference = `${storageOrigin}/test-pages/a/1.png`;
  const database = stubDatabase(({ table, single }) => (table === 'bulles' && single
    ? { data: { x: 10, y: 10, w: 40, h: 30, pages: { url_image: reference } } }
    : undefined));
  await serve(buildApp({ database }), async (origin) => {
    const crop = () => fetch(`${origin}/api/bulles/1/crop`, { headers: { authorization: 'Bearer Admin' } });
    assert.equal((await crop()).status, 500);
    assert.deepEqual(requests, []);

    reference = 'r2://test-pages/a/1.png';
    const response = await crop();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/avif');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const { width, height } = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    assert.deepEqual([width, height], [40, 30]);
    assert.deepEqual(requests, ['GET /test-pages/a/1.png']);
  });
});
