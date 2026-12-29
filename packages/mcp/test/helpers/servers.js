import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createAdminContext, createAdminServer } from '../../src/servers/admin.js';
import { API_URL } from './fakeSite.js';

export async function connect(server) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return {
    client,
    async call(name, args) {
      const { content, isError = false } = await client.callTool({ name, arguments: args });
      return {
        isError,
        text: content.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n'),
        images: content.filter(({ type }) => type === 'image'),
      };
    },
  };
}

export async function temporaryDirectory(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'poneglyph-mcp-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

/** Admin server on a fake site, logged in, with an OCR engine that returns `items` for every page. */
export async function startAdmin(t, site, items = []) {
  const directory = await temporaryDirectory(t);
  const sessionFile = path.join(directory, 'session.json');
  await fs.writeFile(sessionFile, JSON.stringify({ access_token: 'admin-token', expires_at: Date.now() / 1000 + 3600, email: 'admin@test' }));
  const engine = {
    readPage: async () => ({ width: 400, height: 600, items }),
    readAreas: async (_image, areas) => areas.map(() => ({ indra: 'Zone', falcon: 'Zone' })),
    preparation: () => null,
  };
  const context = createAdminContext({ apiUrl: API_URL, defaultSeries: null, sessionFile, draftsDir: path.join(directory, 'drafts') }, { fetchImpl: site.fetchImpl, engine });
  return connect(createAdminServer(context));
}
