const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { loadEnv } = require('../src/config/env');
const { createShutdown } = require('../src/utils/gracefulShutdown');

const SUPABASE = {
  SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_ANON_KEY: 'anon-key', SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
};
// Exactly the variables set in Coolify.
const PRODUCTION = {
  ...SUPABASE,
  NODE_ENV: 'production', PORT: '3001', SOURCE_COMMIT: 'abc123',
  GOOGLE_API_KEY: 'google-key', VOYAGE_API_KEY: 'voyage-key',
  R2_ENDPOINT: 'http://127.0.0.1:9', R2_ACCESS_KEY_ID: 'access-key', R2_SECRET_ACCESS_KEY: 'secret-access-key',
  R2_BUCKET_NAME: 'public-media', R2_PAGES_BUCKET_NAME: 'private-pages', R2_PUBLIC_URL: 'https://media.example.test',
};

test('the current production variables are enough', () => {
  const env = loadEnv(PRODUCTION);
  assert.equal(env.isProduction, true);
  assert.equal(env.port, 3001);
  assert.equal(env.commit, 'abc123');
  assert.equal(env.trustedProxies, null);
  assert.equal(env.chapterImportWorkerEnabled, true);
  assert.deepEqual(env.missingRecommended, []);
});

test('development only needs Supabase, and blank variables count as missing', () => {
  const env = loadEnv({ ...SUPABASE, PORT: '', GOOGLE_API_KEY: ' ', ALLOWED_ORIGINS: 'http://localhost:3002, http://localhost:3003,' });
  assert.equal(env.port, 3001);
  assert.deepEqual(env.allowedOrigins, ['http://localhost:3002', 'http://localhost:3003']);
  assert.deepEqual(env.missingRecommended, ['GOOGLE_API_KEY', 'VOYAGE_API_KEY']);
});

test('every problem is named at once, without any value', () => {
  assert.throws(
    () => loadEnv({
      ...PRODUCTION, SUPABASE_URL: 'secret-not-a-url', SUPABASE_SERVICE_ROLE_KEY: '', R2_PAGES_BUCKET_NAME: undefined,
      PORT: '99999', TRUSTED_PROXY_CIDRS: '0.0.0.0/0',
    }),
    (error) => {
      const names = error.problems.map((problem) => problem.split(' ')[0]).sort();
      assert.deepEqual(names, ['PORT', 'R2_PAGES_BUCKET_NAME', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL', 'TRUSTED_PROXY_CIDRS']);
      assert.doesNotMatch(error.message, /secret-not-a-url|99999/);
      return true;
    }
  );
});

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// Started outside the repository so that no local .env is read.
function startProcess(env) {
  const child = spawn(process.execPath, [path.join(__dirname, '../src/index.js')], {
    cwd: os.tmpdir(),
    env: { ...env, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: os.tmpdir() },
  });
  let output = '';
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
  return { child, exited, output: () => output };
}

test('the server starts with the production variables, answers its probe and stops on SIGTERM', async () => {
  const port = await freePort();
  const { child, exited, output } = startProcess({ ...PRODUCTION, PORT: String(port) });
  try {
    let response;
    for (let attempt = 0; !response && attempt < 100 && child.exitCode === null; attempt += 1) {
      response = await fetch(`http://127.0.0.1:${port}/healthz`).catch(() => new Promise((resolve) => setTimeout(resolve, 100)));
    }
    assert.ok(response, output());
    assert.deepEqual(await response.json(), { status: 'ok', commit: 'abc123' });
  } finally {
    child.kill('SIGTERM');
  }
  const code = await exited;
  // Windows kills the process without running its signal handlers.
  if (process.platform !== 'win32') assert.equal(code, 0, output());
});

test('the server refuses to start without a required variable and says which one', async () => {
  const { exited, output } = startProcess({ ...PRODUCTION, SUPABASE_SERVICE_ROLE_KEY: '' });
  assert.equal(await exited, 1);
  assert.match(output(), /SUPABASE_SERVICE_ROLE_KEY is missing/);
  assert.doesNotMatch(output(), /secret-access-key/);
});

function fakeServer({ closes = true } = {}) {
  return {
    connectionsClosed: false,
    close(callback) { if (closes) setImmediate(callback); },
    closeAllConnections() { this.connectionsClosed = true; },
  };
}
const silentLog = { info() {}, warn() {}, error() {} };

test('shutdown waits for the requests and the background work, once', async () => {
  const exits = [];
  let finished = false;
  const shutdown = createShutdown({
    server: fakeServer(), log: silentLog, exit: (code) => exits.push([code, finished]),
    stopBackgroundWork: async () => { await new Promise((resolve) => setTimeout(resolve, 20)); finished = true; },
  });
  await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);
  assert.deepEqual(exits, [[0, true]]);
});

test('shutdown exits at the deadline when a request or a job never ends', async () => {
  for (const [server, stopBackgroundWork] of [
    [fakeServer({ closes: false }), () => {}],
    [fakeServer(), () => new Promise(() => {})],
  ]) {
    const exits = [];
    await createShutdown({ server, stopBackgroundWork, deadlineMs: 20, log: silentLog, exit: (code) => exits.push(code) })('SIGTERM');
    assert.deepEqual(exits, [0]);
    assert.equal(server.connectionsClosed, true);
  }
});

test('shutdown reports a failure and the exit code of a crash', async () => {
  const exits = [];
  const options = { log: silentLog, exit: (code) => exits.push(code) };
  await createShutdown({ ...options, server: fakeServer(), stopBackgroundWork: async () => { throw new Error('lease'); } })('SIGTERM');
  await createShutdown({ ...options, server: fakeServer() })('uncaughtException', 1);
  assert.deepEqual(exits, [1, 1]);
});
