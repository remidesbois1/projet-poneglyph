import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createPublicApi } from '../src/api.js';
import { createUserContext, createUserServer } from '../src/servers/user.js';
import { API_URL, createFakeSite } from './helpers/fakeSite.js';
import { connect } from './helpers/servers.js';

const BUBBLES = [
  { x: 10, y: 10, w: 50, h: 30, texte_propose: 'Publiée', statut: 'Validé' },
  { x: 10, y: 90, w: 50, h: 30, texte_propose: 'Brouillon', statut: 'Proposé' },
];
const start = (site) => connect(createUserServer(createUserContext({ apiUrl: API_URL, defaultSeries: null }, { fetchImpl: site.fetchImpl })));
const CLI = new URL('../bin/poneglyph-mcp.js', import.meta.url);

test('the public server reads published text only, without any account', async () => {
  const site = createFakeSite({ bubbles: BUBBLES });
  const { client, call } = await start(site);

  const chapter = await call('read_chapter', { chapter: 5 });
  assert.match(chapter.text, /Publiée/);
  assert.doesNotMatch(chapter.text, /Brouillon/);
  const page = await call('view_page', { chapter: 5, page: 1 });
  assert.equal(page.images[0].mimeType, 'image/jpeg');
  assert.match(page.text, /Arc: Baratie\nCharacters: Nami\n\nPubliée$/);
  assert.equal((await call('search', { query: 'Nami', characters: ['Nami'], volume: 1 })).isError, false);
  await call('list_chapters', {});
  await call('list_characters', {});

  assert.ok(site.calls.every(({ method, authorization }) => method === 'GET' && authorization === null));
  assert.ok(site.calls.every(({ path }) => !/original|miniature|admin/.test(path)));
  const { tools } = await client.listTools();
  assert.ok(tools.every(({ annotations }) => annotations.readOnlyHint));
});

test('the public client refuses the unblurred images', async () => {
  const site = createFakeSite();
  const api = createPublicApi({ apiUrl: API_URL, fetchImpl: site.fetchImpl });
  for (const path of ['/api/pages/101/image/original', '/api/pages/101/image/miniature', '/api/admin/hierarchy', '/api/pages/101/image/../image/original']) {
    await assert.rejects(api.get(path), /not available to the public server/);
  }
  assert.deepEqual(site.calls, []);
  assert.deepEqual(Object.keys(api), ['get']);
});

test('unknown chapters and pages are named in the error', async () => {
  const { call } = await start(createFakeSite());
  assert.match((await call('read_chapter', { chapter: 9 })).text, /Chapter 9 of One Piece is not in the library/);
  assert.match((await call('view_page', { chapter: 5, page: 8 })).text, /has no page 8 \(pages 1 to 3\)/);
  assert.match((await call('read_chapter', { chapter: 5, series: 'naruto' })).text, /Unknown series "naruto". Available: one-piece/);
});

test('the public server answers over HTTP and the admin one refuses to', async (t) => {
  const child = spawn(process.execPath, [CLI.pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'user', '--http', '0'], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => child.kill());
  let output = '';
  const url = await new Promise((resolve, reject) => {
    child.stderr.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/http:\S+/);
      if (match) resolve(match[0]);
    });
    child.once('exit', () => reject(new Error(output)));
  });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  assert.equal((await client.listTools()).tools.length, 5);
  await client.close();
  assert.equal((await fetch(url)).status, 405);

  const admin = spawn(process.execPath, [CLI.pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'admin', '--http', '0'], { stdio: 'ignore' });
  assert.equal(await new Promise((resolve) => { admin.once('exit', resolve); }), 1);
});
