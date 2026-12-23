const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { createHealthRouter } = require('../src/routes/healthRoutes');
const { serve } = require('./helpers/routeHarness');

const mount = (options) => express().use(createHealthRouter(options));

test('liveness reports the deployed commit without touching any dependency', async () => {
  const app = mount({ commit: 'abc123', checks: { database: () => assert.fail('must not run') } });
  await serve(app, async (origin) => {
    const response = await fetch(`${origin}/healthz`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok', commit: 'abc123' });
  });
});

test('readiness names the failing dependency, hides its error and recovers after the cache expires', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', (line) => logs.push(line));
  let time = 0;
  let calls = 0;
  let healthy = false;
  const app = mount({
    now: () => time,
    cacheMs: 1_000,
    checks: {
      database: async () => { calls += 1; if (!healthy) throw new Error('relation "mangas" does not exist'); },
      storage: async () => {},
    },
  });
  await serve(app, async (origin) => {
    const responses = await Promise.all([1, 2, 3].map(() => fetch(`${origin}/readyz`)));
    assert.deepEqual(responses.map((response) => response.status), [503, 503, 503]);
    assert.equal(calls, 1);
    const text = await responses[0].text();
    assert.deepEqual(JSON.parse(text).checks, { database: 'error', storage: 'ok' });
    assert.doesNotMatch(text, /relation/);
    assert.match(logs[0], /relation/);

    healthy = true;
    time = 1_000;
    assert.equal((await fetch(`${origin}/readyz`)).status, 200);
  });
});

test('a dependency that never answers counts as unavailable and is aborted', async (t) => {
  t.mock.method(console, 'error', () => {});
  let signal;
  const app = mount({ timeoutMs: 20, checks: { storage: (received) => { signal = received; return new Promise(() => {}); } } });
  await serve(app, async (origin) => {
    assert.equal((await fetch(`${origin}/readyz`)).status, 503);
    assert.equal(signal.aborted, true);
  });
});
