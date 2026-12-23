const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp, serve } = require('./helpers/routeHarness');

// Who may call each route. Mounting a route without declaring it here fails the test.
// public: no token needed. user: any account. staff: Modo and Admin. admin: Admin only.
const ACCESS = {
  public: [
    'GET /', 'GET /healthz', 'GET /readyz', 'GET /openapi.json', 'POST /api/login',
    'GET /api/tomes', 'GET /api/chapitres/tome/:tomeId',
    'GET /api/pages', 'GET /api/pages/:id', 'GET /api/pages/:id/bulles',
    'GET /api/pages/:id/image', 'GET /api/pages/:id/image/thumbnail', 'GET /api/pages/:id/image/miniature',
    'GET /api/search', 'POST /api/search/ocr-match', 'POST /api/search/f2llm-local',
    'GET /api/admin/ai-models/public', 'GET /api/admin/prompts/public',
    'GET /api/analyse/metadata-suggestions',
    'GET /api/stats/landing', 'GET /api/stats/summary', 'GET /api/stats/top-contributors',
    'GET /api/mangas', 'GET /api/mangas/:slug', 'GET /api/mangas/:slug/cover/thumbnail',
    'GET /api/covers/thumbnail',
    'GET /v1/status', 'GET /v1/tomes', 'GET /v1/tomes/:tomeNumero/chapters', 'GET /v1/search', 'GET /v1/stats',
    'GET /v1/quotes/random', 'GET /v1/chapters/:numero', 'GET /v1/chapters/:chapterNo/pages/:pageNo',
    'GET /v2/series', 'GET /v2/series/:seriesSlug/volumes', 'GET /v2/series/:seriesSlug/volumes/:volumeNumber/chapters',
    'GET /v2/series/:seriesSlug/chapters/:chapterNumber/pages/:pageNumber',
  ],
  user: [
    'POST /api/bulles', 'PUT /api/bulles/reorder', 'PUT /api/bulles/:id', 'DELETE /api/bulles/:id',
    'GET /api/bulles/:id/crop', 'GET /api/bulles/:id/history',
    'PUT /api/pages/:id/submit-review',
    'GET /api/pages/:id/image/original', 'GET /api/pages/:id/image/original/thumbnail',
    'GET /api/user/bulles', 'GET /api/user/pages-refusees',
    'GET /api/account/export', 'DELETE /api/account',
  ],
  staff: [
    'GET /api/admin/hierarchy', 'GET /api/admin/pages/:id/bulles',
    'GET /api/bulles/pending', 'PUT /api/bulles/:id/validate', 'PUT /api/bulles/:id/reject',
    'GET /api/moderation/pages', 'PUT /api/moderation/pages/:id/approve', 'PUT /api/moderation/pages/:id/reject',
    'POST /api/analyse/page-description',
  ],
  admin: [
    'GET /api/admin/mangas/all', 'PATCH /api/admin/mangas/:id/toggle',
    'POST /api/admin/tomes', 'PATCH /api/admin/tomes/:id', 'DELETE /api/admin/tomes/:id',
    'PATCH /api/admin/chapitres/:id', 'DELETE /api/admin/chapitres/:id',
    'POST /api/admin/chapitres/upload', 'GET /api/admin/chapter-imports/:id', 'POST /api/admin/chapter-imports/:id/cancel',
    'POST /api/admin/upload/page', 'POST /api/admin/tomes/batch-pages',
    'GET /api/admin/banned-ips', 'POST /api/admin/banned-ips', 'DELETE /api/admin/banned-ips/:ip',
    'GET /api/admin/covers', 'POST /api/admin/covers',
    'GET /api/admin/ai-models', 'PUT /api/admin/ai-models', 'GET /api/admin/prompts', 'PUT /api/admin/prompts',
    'GET /api/admin/ai-models/embedding-stats', 'GET /api/admin/ai-models/semantic-rebuild-status',
    'POST /api/admin/ai-models/rebuild-page-semantic-data',
    'POST /api/admin/ai-models/trigger-backfill', 'POST /api/admin/ai-models/trigger-backfill-voyage',
    'POST /api/admin/ai-models/trigger-backfill-f2llm',
    'GET /api/admin/ai-models/backfills', 'POST /api/admin/ai-models/backfills/:provider/stop',
    'PUT /api/pages/:id/status', 'PUT /api/bulles/validate-all',
    'DELETE /api/bulles/page/:pageId', 'DELETE /api/bulles/chapter/:chapterId',
    'PUT /api/moderation/pages/approve-all',
    'GET /api/ocr-batches/capabilities', 'GET /api/ocr-batches', 'POST /api/ocr-batches',
    'GET /api/ocr-batches/:jobId', 'GET /api/ocr-batches/:jobId/export', 'POST /api/ocr-batches/:jobId/lease',
    'POST /api/ocr-batches/:jobId/commands', 'POST /api/ocr-batches/:jobId/pages/:pageId/apply',
    'GET /api/ocr-batches/:jobId/pages/:pageId/image', 'POST /api/ocr-batches/:jobId/approve',
  ],
};

// Express 4 only keeps the regular expression of a mount path.
function mountPath(layer) {
  if (layer.regexp.fast_slash) return '';
  return layer.regexp.source.replace(/^\^/, '').replace('\\/?(?=\\/|$)', '').replace(/\\(.)/g, '$1');
}

function listRoutes(stack, prefix = '') {
  return stack.flatMap((layer) => {
    if (layer.route) {
      return Object.keys(layer.route.methods)
        .map((method) => `${method.toUpperCase()} ${`${prefix}${layer.route.path}`.replace(/(.)\/$/, '$1')}`);
    }
    return layer.handle.stack ? listRoutes(layer.handle.stack, prefix + mountPath(layer)) : [];
  });
}

function call(origin, route, token) {
  const [method, path] = route.split(' ');
  return fetch(origin + path.replace(/:[A-Za-z]+/g, '1'), {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

test('the declared access table lists exactly the mounted routes', () => {
  const declared = Object.values(ACCESS).flat();
  const mounted = listRoutes(buildApp()._router.stack);
  assert.equal(new Set(declared).size, declared.length, 'a route is declared twice');
  assert.deepEqual(mounted.filter((route) => !declared.includes(route)), [], 'mounted without a declared access level');
  assert.deepEqual(declared.filter((route) => !mounted.includes(route)), [], 'declared but no longer mounted');
});

test('every mounted route enforces its declared access level', async (t) => {
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
  const app = buildApp({ limits: { global: 10_000, stats: 10_000, public: 10_000, login: 10_000 } });
  const failures = [];
  const expectRefusal = async (origin, route, token, status, code) => {
    const response = await call(origin, route, token);
    const body = await response.json().catch(() => ({}));
    if (response.status !== status || body.code !== code) {
      failures.push(`${route} as ${token || 'visitor'}: expected ${status} ${code}, got ${response.status} ${body.code}`);
    }
  };

  await serve(app, async (origin) => {
    for (const route of [...ACCESS.user, ...ACCESS.staff, ...ACCESS.admin]) {
      await expectRefusal(origin, route, null, 401, 'SUPABASE_AUTH_REQUIRED');
      await expectRefusal(origin, route, 'expired-token', 401, 'SUPABASE_AUTH_REQUIRED');
    }
    for (const route of [...ACCESS.staff, ...ACCESS.admin]) {
      await expectRefusal(origin, route, 'User', 403, 'SUPABASE_PERMISSION_DENIED');
    }
    for (const route of ACCESS.admin) {
      await expectRefusal(origin, route, 'Modo', 403, 'SUPABASE_PERMISSION_DENIED');
    }
    for (const [routes, token] of [[ACCESS.public, null], [ACCESS.user, 'User']]) {
      for (const route of routes) {
        const { status } = await call(origin, route, token);
        if (status === 401 || status === 403) failures.push(`${route} as ${token || 'visitor'}: refused with ${status}`);
      }
    }
  });
  assert.deepEqual(failures, []);
});
