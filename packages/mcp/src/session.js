import fs from 'node:fs/promises';
import path from 'node:path';

const EXPIRY_MARGIN_S = 60;
const LOGIN_HINT = 'Run "poneglyph-mcp login" in a terminal, then try again.';

export class SessionError extends Error {
  constructor(message) {
    super(`${message} ${LOGIN_HINT}`);
    this.name = 'SessionError';
  }
}

export function createSessionStore(file) {
  return {
    file,
    async read() {
      try {
        return JSON.parse(await fs.readFile(file, 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw new SessionError(`The session file is unreadable (${error.message}).`);
      }
    },
    async write(session) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(session, null, 2), { mode: 0o600 });
      await fs.rename(temporary, file);
    },
    clear: () => fs.rm(file, { force: true }),
  };
}

const pickSession = ({ access_token, refresh_token, expires_at, user }) => ({
  access_token,
  refresh_token,
  expires_at,
  email: user?.email ?? null,
});

/** `supabase` (`{ url, anonKey }`, both public) lets the session be renewed; without it, it lasts one hour. */
export async function login({ api, store, email, password, supabase }) {
  const { session } = await api.post('/api/login', { email, password });
  const saved = { ...pickSession(session), supabase };
  await store.write(saved);
  return saved;
}

/** Access token of the saved account, renewed when it expires and shared between processes through the file. */
export function createSession({ store, fetchImpl = fetch, now = () => Date.now() / 1000 }) {
  let current = null;
  let renewal = null;
  const isFresh = (session) => session.expires_at - EXPIRY_MARGIN_S > now();

  async function renew(rejectedToken) {
    // Another MCP process may already have renewed it: a refresh token is only valid once.
    const saved = await store.read();
    if (!saved) throw new SessionError('You are not logged in.');
    if (isFresh(saved) && saved.access_token !== rejectedToken) {
      current = saved;
      return;
    }
    if (!saved.supabase || !saved.refresh_token) throw new SessionError('The session has expired.');
    const response = await fetchImpl(`${saved.supabase.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: saved.supabase.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: saved.refresh_token }),
    });
    if (response.status >= 500 || response.status === 429) throw new Error('The session could not be renewed: Supabase is unavailable. Try again in a moment.');
    if (!response.ok) throw new SessionError('The session has expired.');
    current = { ...saved, ...pickSession(await response.json()) };
    await store.write(current);
  }

  function refresh(rejectedToken) {
    renewal ??= renew(rejectedToken).finally(() => { renewal = null; });
    return renewal;
  }

  return {
    refresh,
    async token() {
      current ??= await store.read();
      if (!current) throw new SessionError('You are not logged in.');
      if (!isFresh(current)) await refresh(current.access_token);
      return current.access_token;
    },
    async email() {
      return (current ?? await store.read())?.email ?? null;
    },
  };
}
