const http = require('node:http');
const express = require('express');

const CONFIG_PATH = require.resolve('../../src/config/supabaseClient');

// Replaces the shared Supabase clients before a route module is loaded.
// Every module already loaded from src/ is dropped so the stub is really used.
function loadWithSupabase(modulePath, clients) {
  const resolved = require.resolve(modulePath);
  const srcRoot = require('node:path').resolve(__dirname, '../../src');
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(srcRoot)) delete require.cache[key];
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

async function withApp(mount, callback) {
  const app = express();
  app.use(express.json());
  mount(app);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

module.exports = { loadWithSupabase, roleAuth, withApp };
