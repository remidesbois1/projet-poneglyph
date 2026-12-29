import os from 'node:os';
import path from 'node:path';

const APP = 'poneglyph-mcp';

/** Files stay out of the repository: the session is a secret, the drafts describe unpublished pages. */
export function loadConfig(env = process.env) {
  const home = os.homedir();
  const [configRoot, dataRoot] = process.platform === 'win32'
    ? [env.APPDATA ?? path.join(home, 'AppData/Roaming'), env.LOCALAPPDATA ?? path.join(home, 'AppData/Local')]
    : [env.XDG_CONFIG_HOME ?? path.join(home, '.config'), env.XDG_DATA_HOME ?? path.join(home, '.local/share')];
  const configDir = env.PONEGLYPH_MCP_HOME ?? path.join(configRoot, APP);
  const dataDir = env.PONEGLYPH_MCP_HOME ?? path.join(dataRoot, APP);
  return {
    apiUrl: (env.PONEGLYPH_API_URL || 'https://api.poneglyph.fr').replace(/\/+$/, ''),
    defaultSeries: env.PONEGLYPH_SERIES || null,
    sessionFile: path.join(configDir, 'session.json'),
    draftsDir: path.join(dataDir, 'drafts'),
    modelsDir: path.join(dataDir, 'models'),
  };
}
