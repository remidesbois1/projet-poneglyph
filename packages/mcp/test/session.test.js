import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createApi } from '../src/api.js';
import { createSession, createSessionStore } from '../src/session.js';
import { API_URL, createFakeSite } from './helpers/fakeSite.js';
import { temporaryDirectory } from './helpers/servers.js';

const inOneHour = () => Date.now() / 1000 + 3600;
const supabase = { url: 'https://supabase.test', anonKey: 'anon' };

async function setup(t, saved) {
  const store = createSessionStore(path.join(await temporaryDirectory(t), 'session.json'));
  if (saved) await store.write(saved);
  const renewals = [];
  const session = createSession({
    store,
    fetchImpl: async (url, { body, headers }) => {
      renewals.push({ url: String(url), headers, body: JSON.parse(body) });
      return Response.json({ access_token: 'new', refresh_token: 'next', expires_at: inOneHour(), user: { email: 'a@test' } });
    },
  });
  return { store, session, renewals };
}

test('an expired session is renewed once for simultaneous calls, and saved', async (t) => {
  const { store, session, renewals } = await setup(t, { access_token: 'old', refresh_token: 'first', expires_at: 0, supabase });
  assert.deepEqual(await Promise.all([session.token(), session.token()]), ['new', 'new']);
  assert.equal(renewals.length, 1);
  assert.equal(renewals[0].url, 'https://supabase.test/auth/v1/token?grant_type=refresh_token');
  assert.deepEqual(renewals[0].body, { refresh_token: 'first' });
  const saved = await store.read();
  assert.equal(saved.refresh_token, 'next');
  assert.deepEqual(saved.supabase, supabase);
});

test('a session renewed by another process is reused', async (t) => {
  const { store, session, renewals } = await setup(t, { access_token: 'old', refresh_token: 'first', expires_at: inOneHour(), supabase });
  assert.equal(await session.token(), 'old');
  await store.write({ access_token: 'theirs', refresh_token: 'second', expires_at: inOneHour(), supabase });
  await session.refresh('old');
  assert.equal(await session.token(), 'theirs');
  assert.deepEqual(renewals, []);
});

test('without a usable session, the error says how to log in', async (t) => {
  const { session } = await setup(t, null);
  await assert.rejects(session.token(), /not logged in\. Run "poneglyph-mcp login"/);
  const { session: expired } = await setup(t, { access_token: 'old', expires_at: 0, supabase: null });
  await assert.rejects(expired.token(), /expired\. Run "poneglyph-mcp login"/);
});

test('a refused token is renewed and the request repeated', async (t) => {
  const site = createFakeSite();
  const { session } = await setup(t, { access_token: 'old', refresh_token: 'first', expires_at: inOneHour(), supabase });
  const api = createApi({ apiUrl: API_URL, session, fetchImpl: site.fetchImpl });
  site.failOnce('GET', /mangas/, () => site.json({ code: 'SUPABASE_AUTH_REQUIRED', error: 'Expiré' }, 401));
  assert.equal((await api.get('/api/mangas')).length, 1);
  assert.deepEqual(site.calls.map(({ authorization }) => authorization), ['Bearer old', 'Bearer new']);
});

test('reads are repeated after a failure, writes are not', async () => {
  const site = createFakeSite();
  const delays = [];
  const api = createApi({ apiUrl: API_URL, fetchImpl: site.fetchImpl, wait: async (ms) => { delays.push(ms); } });
  site.failOnce('GET', /mangas/, () => { throw new TypeError('fetch failed'); });
  site.failOnce('GET', /mangas/, () => new Response('{}', { status: 429, headers: { 'Retry-After': '3' } }));
  assert.equal((await api.get('/api/mangas')).length, 1);
  assert.deepEqual(delays, [500, 3000]);

  site.failOnce('POST', /bulles/, () => { throw new TypeError('fetch failed'); });
  await assert.rejects(api.post('/api/bulles', {}), /may have been applied/);
  assert.equal(site.writes().length, 1);
});
