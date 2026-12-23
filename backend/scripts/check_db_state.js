// Read-only check of a Supabase project: applied migrations and public exposure.
// Uses REST only (GET/HEAD), writes nothing and never prints a key or a row.
// Usage: npm run db:check
const path = require('node:path');
const migrations = require('../sql/migrations.json');

const PUBLIC_TABLES = ['chapitres', 'mangas', 'tomes'];
// Object left by each migration that REST can see. The others need the register.
const EVIDENCE = {
  '2026-06-28_add_f2llm_embeddings.sql': { column: 'pages.embedding_f2llm' },
  '2026-07-01_add_training_jobs.sql': { column: 'training_jobs.id' },
  '2026-08-01_add_resumable_chapter_imports.sql': { column: 'chapter_import_jobs.id' },
  '2026-08-01_lock_moderated_bubble_mutations.sql': { rpc: 'moderate_proposed_bubble' },
  '2026-08-01_secure_bubble_reordering.sql': { rpc: 'reorder_page_bubbles' },
  '2026-08-19_add_llm_prompts.sql': { column: 'llm_prompts.key' },
  '2026-10-01_astra_semantic_rebuild.sql': { column: 'pages.description_model' },
  '2026-10-24_add_ocr_batches.sql': { column: 'ocr_batch_jobs.id' },
  '2026-10-25_admin_ocr_workflow.sql': { column: 'admin_bubble_audit.id' },
  '2026-12-23_03_indexes_and_search.sql': { rpc: 'match_pages_filtered' },
  '2026-12-23_04_integrity.sql': { column: 'schema_migrations.filename' },
  '2026-12-23_05_privacy.sql': { rpc: 'anonymize_and_delete_user' },
};

async function checkDatabase({ url, anonKey, serviceKey, fetchImpl = fetch }) {
  const base = `${url.replace(/\/+$/, '')}/rest/v1/`;
  const request = (resource, key, method = 'GET') => fetchImpl(base + resource, {
    method, headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000),
  });

  const response = await request('', serviceKey);
  if (!response.ok) throw new Error(`Supabase a répondu ${response.status} à la lecture du schéma.`);
  const { definitions = {}, paths = {} } = await response.json();
  const exists = ({ column, rpc }) => {
    if (rpc) return Boolean(paths[`/rpc/${rpc}`]);
    const [table, name] = column.split('.');
    return Boolean(definitions[table]?.properties?.[name]);
  };

  let recorded = null;
  if (definitions.schema_migrations) {
    const register = await request('schema_migrations?select=filename', serviceKey);
    if (!register.ok) throw new Error(`Supabase a répondu ${register.status} à la lecture du registre.`);
    recorded = new Set((await register.json()).map((row) => row.filename));
  }
  const states = migrations.map(({ file, supersededBy }) => {
    let state = 'inconnue';
    if (EVIDENCE[file] && !exists(EVIDENCE[file])) state = 'absente';
    else if (recorded) state = recorded.has(file) ? 'appliquée' : 'absente';
    else if (EVIDENCE[file]) state = 'appliquée';
    return { file, supersededBy, state };
  });

  const readable = [];
  for (const table of Object.keys(definitions)) {
    const { status } = await request(`${table}?limit=0`, anonKey, 'HEAD');
    if (status === 200 || status === 206) readable.push(table);
    else if (status !== 401 && status !== 403) throw new Error(`Supabase a répondu ${status} pour ${table} avec la clé publique.`);
  }
  return {
    states,
    hasRegister: Boolean(recorded),
    missing: states.filter(({ state }) => state === 'absente').map(({ file }) => file),
    exposed: readable.filter((table) => !PUBLIC_TABLES.includes(table)).sort(),
  };
}

async function main() {
  const root = path.resolve(__dirname, '..');
  require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
  const { SUPABASE_URL: url, SUPABASE_ANON_KEY: anonKey, SUPABASE_SERVICE_ROLE_KEY: serviceKey } = process.env;
  if (!url || !anonKey || !serviceKey) throw new Error('SUPABASE_URL, SUPABASE_ANON_KEY et SUPABASE_SERVICE_ROLE_KEY sont requis.');

  const { states, hasRegister, missing, exposed } = await checkDatabase({ url, anonKey, serviceKey });
  for (const { file, supersededBy, state } of states) {
    console.log(`${state.padEnd(10)} ${file}${supersededBy ? ` (remplacée par ${supersededBy})` : ''}`);
  }
  if (!hasRegister) console.log('\nRegistre absent : « inconnue » veut dire invisible par REST. Il arrive avec 2026-12-23_04_integrity.sql.');
  console.log(exposed.length
    ? `\nALERTE : tables que la clé publique peut interroger : ${exposed.join(', ')}`
    : '\nAucune table privée accessible avec la clé publique.');
  if (missing.length) console.log(`${missing.length} migration(s) absente(s). Ordre et marche à suivre : documentation/database.md`);
  if (missing.length || exposed.length) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { checkDatabase };
