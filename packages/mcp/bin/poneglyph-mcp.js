#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { text as readStream } from 'node:stream/consumers';
import { parseArgs, parseEnv } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createApi } from '../src/api.js';
import { loadConfig } from '../src/config.js';
import { createSessionStore, login } from '../src/session.js';

const USAGE = `Usage: poneglyph-mcp <command>

  user [--http <port>] [--host <address>]   public server: published text and blurred images
  admin                                     annotation server, with the logged-in account
  login [--email <email>] [--password-stdin]
  logout
  models                                    downloads the OCR models (about 650 MB)
`;

/** The two values the site already gives to every browser: enough to renew a session, not to bypass any right. */
async function readSupabaseSettings(env) {
  let site = {};
  try {
    site = parseEnv(await readFile(new URL('../../../frontend/.env', import.meta.url), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const url = env.PONEGLYPH_SUPABASE_URL ?? site.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = env.PONEGLYPH_SUPABASE_ANON_KEY ?? site.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && anonKey ? { url: url.replace(/\/+$/, ''), anonKey } : null;
}

async function ask(question, { hidden = false } = {}) {
  let isMuted = false;
  const output = new Writable({ write(chunk, _encoding, done) { if (!isMuted) process.stderr.write(chunk); done(); } });
  const prompt = readline.createInterface({ input: process.stdin, output, terminal: true });
  const answer = prompt.question(question);
  isMuted = hidden;
  try {
    return await answer;
  } finally {
    prompt.close();
    if (hidden) process.stderr.write('\n');
  }
}

async function runLogin(config, { email, 'password-stdin': fromStdin }) {
  const account = email ?? await ask('E-mail : ');
  const password = fromStdin ? (await readStream(process.stdin)).replace(/\r?\n$/, '') : await ask('Mot de passe : ', { hidden: true });
  const supabase = await readSupabaseSettings(process.env);
  const store = createSessionStore(config.sessionFile);
  const session = await login({ api: createApi({ apiUrl: config.apiUrl }), store, email: account, password, supabase });
  console.error(`Connecté : ${session.email}. Session enregistrée dans ${store.file}.`);
  if (!supabase) console.error('Réglages Supabase introuvables : la session expirera dans une heure (voir le README).');
}

/** Stateless HTTP transport: one server per request, shared caches, nothing to keep between two calls. */
async function serveHttp({ createServer, port, host }) {
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const listener = http.createServer(async (request, response) => {
    if (new URL(request.url, 'http://localhost').pathname !== '/mcp') return response.writeHead(404).end();
    if (request.method !== 'POST') return response.writeHead(405, { Allow: 'POST' }).end();
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    response.on('close', () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      return await transport.handleRequest(request, response);
    } catch (error) {
      console.error('[mcp] request failed:', error);
      return response.headersSent ? response.end() : response.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => { listener.once('error', reject).listen(port, host, resolve); });
  console.error(`Poneglyph MCP: http://${host}:${listener.address().port}/mcp`);
}

async function main() {
  const { positionals: [command], values } = parseArgs({
    allowPositionals: true,
    options: {
      http: { type: 'string' },
      host: { type: 'string', default: '127.0.0.1' },
      email: { type: 'string' },
      'password-stdin': { type: 'boolean', default: false },
    },
  });
  const config = loadConfig();
  if (values.http !== undefined && command !== 'user') throw new Error('Only the public server can be served over HTTP: the admin server acts with your account.');

  switch (command) {
    case 'user': {
      const { createUserContext, createUserServer } = await import('../src/servers/user.js');
      const context = createUserContext(config);
      if (values.http === undefined) return createUserServer(context).connect(new StdioServerTransport());
      const port = Number(values.http);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid port: ${values.http}`);
      return serveHttp({ createServer: () => createUserServer(context), port, host: values.host });
    }
    case 'admin': {
      const { createAdminContext, createAdminServer } = await import('../src/servers/admin.js');
      return createAdminServer(createAdminContext(config)).connect(new StdioServerTransport());
    }
    case 'login':
      return runLogin(config, values);
    case 'logout':
      await createSessionStore(config.sessionFile).clear();
      return console.error('Déconnecté.');
    case 'models': {
      const { prepareModels } = await import('../src/ocr/models.js');
      await prepareModels(config.modelsDir, (message) => console.error(message));
      return console.error(`Modèles prêts dans ${config.modelsDir}.`);
    }
    default:
      console.error(USAGE);
      process.exitCode = command ? 1 : 0;
      return undefined;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
