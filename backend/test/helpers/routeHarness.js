const http = require('node:http');
const path = require('node:path');
const express = require('express');

const CONFIG_PATH = require.resolve('../../src/config/supabaseClient');
const SRC_ROOT = path.resolve(__dirname, '../../src');
const ROLES = { 'user-id': 'User', 'modo-id': 'Modo', 'admin-id': 'Admin' };

// Replaces the shared Supabase clients before a route module is loaded.
// Every module already loaded from src/ is dropped so the stub is really used.
function loadWithSupabase(modulePath, clients) {
  const resolved = require.resolve(modulePath);
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(SRC_ROOT)) delete require.cache[key];
  }
  require.cache[CONFIG_PATH] = {
    id: CONFIG_PATH,
    filename: CONFIG_PATH,
    loaded: true,
    exports: { supabase: clients.supabase ?? clients.supabaseAdmin, supabaseAdmin: clients.supabaseAdmin, createLoginClient: clients.createLoginClient },
  };
  return require(resolved);
}

// Auth client accepting tokens of the form "User", "Modo" or "Admin".
function roleAuth() {
  return {
    async getUser(token) {
      if (!['User', 'Modo', 'Admin'].includes(token)) return { data: { user: null }, error: { status: 401, code: 'bad_jwt' } };
      return { data: { user: { id: `${token.toLowerCase()}-id` } }, error: null };
    },
  };
}

/**
 * Supabase client whose queries accept any chain of filters. `answer({ table, rpc, args, calls, single })`
 * returns the { data, error } of a query; without an answer the query finds nothing.
 * Profiles match the tokens of roleAuth().
 */
function stubDatabase(answer = () => undefined) {
  function query(target) {
    const calls = [];
    const resolve = async () => {
      const single = calls.some(([name]) => name === 'single' || name === 'maybeSingle');
      const custom = await answer({ ...target, calls, single });
      if (custom) return { data: null, error: null, count: null, ...custom };
      if (target.table === 'profiles' && single) {
        const id = calls.find(([name, column]) => name === 'eq' && column === 'id')?.[2];
        return { data: ROLES[id] ? { role: ROLES[id] } : null, error: null };
      }
      return { data: single ? null : [], error: null, count: 0 };
    };
    const chain = new Proxy({}, {
      get(_, name) {
        if (name === 'then') return (...handlers) => resolve().then(...handlers);
        return (...args) => { calls.push([name, ...args]); return chain; };
      },
    });
    return chain;
  }
  return {
    auth: roleAuth(),
    from: (table) => query({ table }),
    rpc: (name, args) => query({ rpc: name, args }),
  };
}

const TEST_ENV = Object.freeze({
  isProduction: false, port: 0, commit: 'test-commit', allowedOrigins: [], trustedProxies: null,
  chapterImportWorkerEnabled: false, missingRecommended: [],
});

/** The real application, assembled as in production, on stubbed Supabase clients. */
function buildApp({ database = stubDatabase(), env = {}, ...options } = {}) {
  const { createApp } = loadWithSupabase('../../src/app', {
    supabaseAdmin: database,
    createLoginClient: () => database,
  });
  return createApp({ env: { ...TEST_ENV, ...env }, healthChecks: {}, ...options });
}

async function serve(app, callback) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function withApp(mount, callback) {
  const app = express();
  app.use(express.json());
  mount(app);
  return serve(app, callback);
}

module.exports = { buildApp, loadWithSupabase, roleAuth, serve, stubDatabase, withApp };
