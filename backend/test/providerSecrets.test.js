const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const util = require('node:util');
const axios = require('axios');

test('a Voyage failure exposes its status but neither the key nor the query', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(process.stdout, 'write', process.stdout.write.bind(process.stdout));
  const previousKey = process.env.VOYAGE_API_KEY;
  process.env.VOYAGE_API_KEY = 'voyage-secret-key';
  t.after(() => { if (previousKey === undefined) delete process.env.VOYAGE_API_KEY; else process.env.VOYAGE_API_KEY = previousKey; });
  t.mock.method(axios, 'post', async (_url, payload, options) => {
    throw Object.assign(new Error('Request failed'), { config: { ...options, data: payload }, response: { status: 429, config: options } });
  });
  const { generateVoyageEmbedding, rerankVoyage } = require('../src/utils/voyageClient');
  for (const call of [() => generateVoyageEmbedding('requete privee'), () => rerankVoyage('requete privee', ['doc'])]) {
    await assert.rejects(call, (error) => {
      const dump = util.inspect(error, { depth: 10, showHidden: true });
      assert.equal(error.response.status, 429);
      assert.doesNotMatch(dump, /voyage-secret-key|requete privee/);
      return true;
    });
  }
});

test('a user login never changes the identity of the shared anonymous client', async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push([req.url.split('?')[0], req.headers.authorization]);
    res.setHeader('Content-Type', 'application/json');
    res.end(req.url.startsWith('/auth/v1/token')
      ? JSON.stringify({ access_token: 'user-token', refresh_token: 'r', token_type: 'bearer', expires_in: 3600, user: { id: 'u' } })
      : '[]');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });

  const names = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'];
  const previous = names.map((name) => [name, process.env[name]]);
  t.after(() => previous.forEach(([name, value]) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; }));
  process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.SUPABASE_ANON_KEY = 'anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';

  const configPath = require.resolve('../src/config/supabaseClient');
  delete require.cache[configPath];
  const { supabase, createLoginClient } = require(configPath);
  t.after(() => { delete require.cache[configPath]; });

  const { data } = await createLoginClient().auth.signInWithPassword({ email: 'a@example.com', password: 'x' });
  assert.equal(data.session.access_token, 'user-token');
  await supabase.from('mangas').select('*');
  assert.deepEqual(seen.at(-1), ['/rest/v1/mangas', 'Bearer anon-key']);
});
