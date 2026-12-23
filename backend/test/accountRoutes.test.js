const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWithSupabase, withApp } = require('./helpers/routeHarness');
const { createFakeSupabase } = require('./helpers/fakeSupabase');

const PASSWORD = 'mandarine-42';
const VALID_BODY = { confirmation: 'SUPPRIMER', password: PASSWORD };
const uuid = (index) => `00000000-0000-4000-9000-${String(index).padStart(12, '0')}`;

function fixture({ tables, deleteUser, signIn } = {}) {
  const fake = createFakeSupabase({
    roles: { nami: 'User', zoro: 'Admin' },
    tables: { bulles: [], bubble_history: [], ...tables },
    rpc: deleteUser ? { anonymize_and_delete_user: deleteUser } : {},
  });
  const { getUser } = fake.client.auth;
  fake.client.auth.getUser = async (token) => {
    const result = await getUser(token);
    if (result.data.user) result.data.user.email = `${token}@test.fr`;
    return result;
  };
  const logins = [];
  const createLoginClient = () => ({
    auth: {
      async signInWithPassword(credentials) {
        logins.push(credentials);
        if (signIn) return signIn(credentials);
        return credentials.password === PASSWORD
          ? { data: { user: { id: credentials.email.split('@')[0] } }, error: null }
          : { data: { user: null }, error: { status: 400, code: 'invalid_credentials' } };
      },
      signOut: async () => ({ error: null }),
    },
  });
  return { ...fake, logins, createLoginClient, deletions: () => fake.calls.filter((call) => call.rpc) };
}

function withAccount(fake, callback) {
  const router = loadWithSupabase('../../src/routes/accountRoutes', { supabaseAdmin: fake.client, createLoginClient: fake.createLoginClient });
  return withApp((app) => app.use('/api/account', router), (origin) => callback((method, path, { token = 'nami', body } = {}) => (
    fetch(`${origin}/api/account${path}`, {
      method,
      headers: { ...(token && { authorization: `Bearer ${token}` }), 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    })
  )));
}

async function expectAnswer(response, status, code) {
  assert.equal(response.status, status);
  const body = await response.json();
  assert.equal(body.code, code);
  return body;
}

test('both account routes refuse a visitor', async () => {
  const fake = fixture({ deleteUser: async () => ({ data: {}, error: null }) });
  await withAccount(fake, async (call) => {
    for (const token of [null, 'expired']) {
      await expectAnswer(await call('GET', '/export', { token }), 401, 'SUPABASE_AUTH_REQUIRED');
      await expectAnswer(await call('DELETE', '', { token, body: VALID_BODY }), 401, 'SUPABASE_AUTH_REQUIRED');
    }
  });
  assert.equal(fake.logins.length, 0);
  assert.equal(fake.deletions().length, 0);
});

test('deletion needs the typed confirmation and nothing but the password', async () => {
  const fake = fixture({ deleteUser: async () => ({ data: {}, error: null }) });
  await withAccount(fake, async (call) => {
    for (const body of [undefined, { password: PASSWORD }, { ...VALID_BODY, confirmation: 'supprimer' }, { confirmation: 'SUPPRIMER' }, { ...VALID_BODY, p_user: 'zoro' }]) {
      assert.equal((await call('DELETE', '', { body })).status, 400);
    }
  });
  assert.equal(fake.logins.length, 0);
  assert.equal(fake.deletions().length, 0);
});

test('a wrong password, another account or an outage deletes nothing, and the password is never logged', async (t) => {
  const lines = [];
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...values) => lines.push(values.join(' ')));
  const deleteUser = async () => ({ data: {}, error: null });
  const attempt = async (options, body, status, code) => {
    const fake = fixture({ deleteUser, ...options });
    await withAccount(fake, async (call) => expectAnswer(await call('DELETE', '', { body }), status, code));
    assert.equal(fake.logins[0].email, 'nami@test.fr');
    assert.equal(fake.deletions().length, 0);
  };
  await attempt({}, { ...VALID_BODY, password: 'secret-errone' }, 401, 'INVALID_CREDENTIALS');
  await attempt({ signIn: async () => ({ data: { user: { id: 'zoro' } }, error: null }) }, VALID_BODY, 401, 'INVALID_CREDENTIALS');
  await attempt({ signIn: async () => ({ data: {}, error: { status: 503 } }) }, VALID_BODY, 503, 'PASSWORD_CHECK_UNAVAILABLE');
  assert.doesNotMatch(lines.join('\n'), /secret-errone|mandarine/);
});

test('deletion removes the account of the token and no other', async (t) => {
  t.mock.method(console, 'log', () => {});
  const fake = fixture({ deleteUser: async () => ({ data: { deleted: 'nami', reassigned: {} }, error: null }) });
  await withAccount(fake, async (call) => {
    assert.equal((await call('DELETE', '', { body: VALID_BODY })).status, 204);
  });
  assert.deepEqual(fake.deletions(), [{ rpc: 'anonymize_and_delete_user', params: { p_user: 'nami' } }]);
});

test('a missing function, the last administrator and a database failure are told apart', async (t) => {
  t.mock.method(console, 'error', () => {});
  const refusal = async (deleteUser, status, code) => {
    let body;
    await withAccount(fixture({ deleteUser }), async (call) => {
      body = await expectAnswer(await call('DELETE', '', { token: 'zoro', body: VALID_BODY }), status, code);
    });
    return body.error;
  };
  assert.match(await refusal(undefined, 503, 'ACCOUNT_DELETION_UNAVAILABLE'), /pas encore disponible/);
  assert.match(await refusal(async () => ({ data: null, error: { code: '55000', message: 'raw' } }), 409, 'LAST_ADMIN'), /dernier administrateur/);
  assert.doesNotMatch(await refusal(async () => ({ data: null, error: { code: '40P01', message: 'deadlock detected' } }), 500, undefined), /deadlock/);
});

test('password attempts are limited per account, for an Admin too', async () => {
  const fake = fixture();
  await withAccount(fake, async (call) => {
    const attempt = (token) => call('DELETE', '', { token, body: { ...VALID_BODY, password: 'faux' } });
    for (let index = 0; index < 5; index += 1) assert.equal((await attempt('zoro')).status, 401);
    await expectAnswer(await attempt('zoro'), 429, 'ACCOUNT_DELETION_RATE_LIMITED');
    assert.equal((await attempt('nami')).status, 401);
  });
  assert.equal(fake.logins.length, 6);
});

test('the export holds every row of the account, past 1000, and nothing of the others', async () => {
  const bubble = (id, owner) => ({ id, id_page: 1, id_user_createur: owner, texte_propose: `Texte ${id}`, statut: 'Proposé' });
  const entry = (index, author) => ({
    id: uuid(index), bubble_id: index, user_id: author, action: 'validate', created_at: '2026-01-01', comment: null, old_data: null,
    new_data: { ...bubble(index, 'zoro'), fts: "'text'", url_image: 'r2://private/page.png' },
  });
  const fake = fixture({
    tables: {
      bulles: Array.from({ length: 2_301 }, (_, index) => bubble(index + 1, index === 0 ? 'zoro' : 'nami')),
      bubble_history: Array.from({ length: 2_001 }, (_, index) => entry(index + 1, index === 0 ? 'zoro' : 'nami')),
    },
  });
  await withAccount(fake, async (call) => {
    const response = await call('GET', '/export');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.match(response.headers.get('content-disposition'), /^attachment; filename="[^"]+\.json"$/);
    const body = await response.json();
    assert.deepEqual(body.profile, { id: 'nami', username: 'nami-name', role: 'User', email: 'nami@test.fr' });
    assert.deepEqual(body.bubbles.map(({ id }) => id), Array.from({ length: 2_300 }, (_, index) => index + 2));
    assert.deepEqual(body.bubble_history.map(({ bubble_id: id }) => id), Array.from({ length: 2_000 }, (_, index) => index + 2));
    assert.deepEqual(body.bubble_history[0].new_data, { id: 2, id_page: 1, texte_propose: 'Texte 2', statut: 'Proposé' });
  });
  assert.doesNotMatch(fake.calls.find((call) => call.table === 'bulles').select, /\*|embedding|fts|url/);
});

test('a failed read never produces a partial export', async (t) => {
  t.mock.method(console, 'error', () => {});
  const fake = fixture({ tables: { bubble_history: new Error('connection lost') } });
  await withAccount(fake, async (call) => {
    const response = await call('GET', '/export');
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('content-disposition'), null);
    assert.match((await response.json()).error, /export de vos données a échoué/);
  });
});
