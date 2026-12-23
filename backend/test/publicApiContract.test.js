const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  PUBLIC_API_ROUTE_PATHS,
  PUBLIC_API_VERSIONS,
  publicApiSpec,
} = require('../src/openapi/publicApi');

const { createPublicV1Router } = require('../src/routes/v1/publicRoutes');
const { createPublicV2Repository, createPublicV2Router } = require('../src/routes/v2/publicRoutes');
const { withApp } = require('./helpers/routeHarness');
const { MANGAS, createFakeSupabase, inChapter } = require('./helpers/fakeSupabase');

const repositoryRoot = path.join(__dirname, '..', '..');

// The few JSON Schema keywords used by the contract.
function assertMatches(schema, value, at = '$') {
  if (schema.$ref) return assertMatches(publicApiSpec.components.schemas[schema.$ref.split('/').pop()], value, at);
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
  assert.ok([schema.type].flat().includes(actual), `${at}: expected ${schema.type}, received ${actual}`);
  if (actual === 'array') value.forEach((item, index) => assertMatches(schema.items, item, `${at}[${index}]`));
  if (actual !== 'object') return undefined;
  for (const name of schema.required || []) assert.ok(name in value, `${at}.${name} is missing`);
  for (const [name, child] of Object.entries(value)) {
    if (schema.properties?.[name]) assertMatches(schema.properties[name], child, `${at}.${name}`);
    else assert.notEqual(schema.additionalProperties, false, `${at}.${name} is not documented`);
  }
  return undefined;
}

function listGetRoutes(router, mountPath) {
  return router.stack
    .filter((layer) => layer.route?.methods.get)
    .map((layer) => `${mountPath}${layer.route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`)
    .sort();
}

// One published series with one volume, chapter, page and bubble.
function createCatalogue() {
  const [series] = MANGAS;
  const page = { id: 31, numero_page: 1, description: { content: 'x', metadata: { arc: 'Romance Dawn', characters: ['Luffy'] } }, ...inChapter(series) };
  Object.assign(page.chapitres, { id: 21, titre: 'Romance Dawn' });
  Object.assign(page.chapitres.tomes, { id: 11, titre: null });
  return createFakeSupabase({ tables: {
    mangas: MANGAS,
    tomes: [{ id: 11, numero: 1, titre: null, cover_url: null, manga_id: series.id, mangas: { ...series }, chapitres: [{ id: 21, numero: 1, titre: 'Romance Dawn' }] }],
    chapitres: [{ id: 21, id_tome: 11, numero: 1, titre: 'Romance Dawn', tomes: page.chapitres.tomes, pages: [{ id: 31, bulles: [{ statut: 'Validé', count: 1 }] }] }],
    pages: [page],
    bulles: [{ id: 41, id_page: 31, texte_propose: 'Je serai le roi des pirates !', order: null, statut: 'Validé', pages: page }],
  } }).client;
}

function mountPublicApi(app) {
  const client = createCatalogue();
  app.use('/v1', createPublicV1Router({ client }));
  app.use('/v2', createPublicV2Router({ repository: createPublicV2Repository(client) }));
}

test('OpenAPI declares every public route and nothing else', () => {
  const runtimeV1 = listGetRoutes(createPublicV1Router({ client: {} }), '/v1');
  const runtimeV2 = listGetRoutes(createPublicV2Router({ repository: {} }), '/v2');
  assert.deepEqual(runtimeV1, [...PUBLIC_API_ROUTE_PATHS.v1].sort());
  assert.deepEqual(runtimeV2, [...PUBLIC_API_ROUTE_PATHS.v2].sort());
  assert.deepEqual(Object.keys(publicApiSpec.paths).sort(), ['/openapi.json', ...runtimeV1, ...runtimeV2].sort());
});

test('real v2 responses match their documented schema, errors included', async () => {
  await withApp(mountPublicApi, async (url) => {
    for (const path of PUBLIC_API_ROUTE_PATHS.v2) {
      const { responses, parameters } = publicApiSpec.paths[path].get;
      const target = path.replace(/{(\w+)}/g, (_match, name) => parameters.find((parameter) => parameter.name === name).example);
      for (const [suffix, status] of [['', 200], ['?page=9', 200], ['?page_size=101', 400]]) {
        const response = await fetch(url + target + suffix);
        assert.equal(response.status, status, target + suffix);
        assertMatches(responses[status].content['application/json'].schema, await response.json(), target + suffix);
      }
      if (!path.includes('{')) continue;
      const missing = await fetch(url + target.replace('one-piece', 'unknown'));
      assert.equal(missing.status, 404, target);
      assertMatches(responses[404].content['application/json'].schema, await missing.json());
    }
  });
});

test('v1 still answers on every documented path and announces its removal', async () => {
  await withApp(mountPublicApi, async (url) => {
    for (const path of PUBLIC_API_ROUTE_PATHS.v1) {
      const response = await fetch(`${url}${path.replace(/{\w+}/g, '1')}${path.endsWith('search') ? '?q=pirates' : ''}`);
      assert.equal(response.status, 200, path);
      assert.match(response.headers.get('deprecation'), /^@\d+$/);
      assert.ok(Date.parse(response.headers.get('sunset')) > Date.UTC(2027, 0, 1));
      assert.match(response.headers.get('link'), /rel="successor-version"/);
    }
    const search = await (await fetch(`${url}/v1/search?q=pirates`)).json();
    assert.deepEqual(search.results[0], {
      id: 41, type: 'bubble', content: 'Je serai le roi des pirates !', url: '/api/pages/31/image', context: { tome: 1, chapter: 1, page: 1 },
    });
    assert.equal((await fetch(`${url}/v1/quotes/random?min_length=200`)).status, 404);
  });
});

test('every v2 operation documents limits, bans and a valid example', () => {
  for (const path of PUBLIC_API_ROUTE_PATHS.v2) {
    const { responses } = publicApiSpec.paths[path].get;
    for (const status of ['400', '403', '429', '500']) assert.ok(responses[status], `${path} must document ${status}`);
    assert.ok(responses[429].headers['Retry-After']);
    for (const [status, { content }] of Object.entries(responses)) {
      const { schema, example } = content['application/json'];
      assert.ok(example, `${path} ${status} needs an example`);
      assertMatches(schema, example, `${path} ${status} example`);
    }
  }
});

test('OpenAPI 3.1 operations are uniquely identified and mark only v1 deprecated', () => {
  assert.equal(publicApiSpec.openapi, '3.1.0');
  assert.equal(publicApiSpec.info.title, 'Projet Poneglyph Public API');
  assert.deepEqual(PUBLIC_API_VERSIONS, {
    v2: { status: 'stable', recommended: true },
    v1: { status: 'deprecated', recommended: false },
  });

  const operationIds = [];
  for (const [route, pathItem] of Object.entries(publicApiSpec.paths)) {
    const operation = pathItem.get;
    assert.ok(operation, `${route} must expose GET in the contract`);
    assert.ok(operation.responses?.['200'], `${route} must document a 200 response`);
    operationIds.push(operation.operationId);
    if (route.startsWith('/v1/')) assert.equal(operation.deprecated, true, route);
    if (route.startsWith('/v2/')) assert.notEqual(operation.deprecated, true, route);
  }
  assert.equal(new Set(operationIds).size, operationIds.length);

  const chapterSchema = publicApiSpec.components.schemas.Chapter;
  const pageSchema = publicApiSpec.components.schemas.Page;
  assert.ok(chapterSchema.required.includes('series_slug'));
  assert.ok(pageSchema.required.includes('series_slug'));
  assert.ok(publicApiSpec.components.schemas.Pagination.required.includes('total_pages'));
});

test('README documents the supported versions and contains no fictitious public route', () => {
  const readme = fs.readFileSync(path.join(repositoryRoot, 'README.md'), 'utf8');
  assert.match(readme, /API Publique recommandée[^\n]*\/v2/);
  assert.match(readme, /\/openapi\.json/);
  assert.match(readme, /\*\*v2\*\* \| Stable, recommandée/);
  assert.match(readme, /\*\*v1\*\* \| Dépréciée/);
  assert.match(readme, /\/series\/\{seriesSlug\}\/volumes\/\{volumeNumber\}\/chapters/);
  assert.doesNotMatch(readme, /`\/tomes\/:id`/);
  assert.doesNotMatch(readme, /`\/pages\/:id`/);
});

test('product-facing identity no longer uses the retired project name', () => {
  const files = [
    path.join(repositoryRoot, 'README.md'),
    path.join(__dirname, '..', 'package.json'),
    path.join(__dirname, '..', 'src', 'routes', 'v1', 'publicRoutes.js'),
    path.join(repositoryRoot, 'frontend', 'src', 'app', 'sandbox', 'page.jsx'),
  ];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /One Piece Indexer/i, file);
  }
  const readme = fs.readFileSync(path.join(repositoryRoot, 'README.md'), 'utf8');
  assert.doesNotMatch(readme, /^projet-one-piece-indexer\/$/m);
  assert.match(readme, /^projet-poneglyph\/$/m);
});

test('the served contract is JSON serializable without losing paths', () => {
  const serialized = JSON.stringify(publicApiSpec);
  const parsed = JSON.parse(serialized);
  assert.equal(parsed.info.version, '2.0.0');
  assert.deepEqual(Object.keys(parsed.paths).sort(), Object.keys(publicApiSpec.paths).sort());
});
