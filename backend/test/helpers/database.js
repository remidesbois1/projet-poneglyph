const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { vector } = require('@electric-sql/pglite-pgvector');
const { pg_trgm } = require('@electric-sql/pglite/contrib/pg_trgm');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');

const SQL_DIR = path.join(__dirname, '../../sql');
const MIGRATIONS = require('../../sql/migrations.json').map(({ file }) => file);
const NEW_MIGRATIONS = MIGRATIONS.filter((file) => file.startsWith('2026-12-23_'));
const HISTORICAL_MIGRATIONS = MIGRATIONS.filter((file) => file < '2026-12-23');
// Never applied to production according to the read-only REST checks of 2026-12-23.
const MISSING_IN_PRODUCTION = [
  '2026-07-01_add_training_jobs.sql',
  '2026-07-31_protect_page_media.sql',
  '2026-08-01_add_resumable_chapter_imports.sql',
  '2026-08-01_optimize_ocr_candidate_search.sql',
  '2026-08-01_validate_bubble_inputs.sql',
  '2026-11-04_remove_modal.sql',
];

// What the owner pastes into production, in this order (documentation/database.md).
const PRODUCTION_PASTE_ORDER = [
  '2026-12-23_01_lock_profiles.sql',
  '2026-07-01_add_training_jobs.sql',
  '2026-08-01_add_resumable_chapter_imports.sql',
  '2026-12-23_02_lock_client_writes.sql',
  '2026-12-23_03_indexes_and_search.sql',
  '2026-12-23_04_integrity.sql',
  '2026-12-23_05_privacy.sql',
];

const IDS = {
  admin: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  modo: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  user: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  ghost: '00000000-0000-4000-8000-000000000001',
};

const readSql = (file) => fs.readFileSync(path.join(SQL_DIR, file), 'utf8').replace(/\r/g, '');

// pg_dump announces each object with a "-- Name: x; Type: y; Schema: z; Owner: o" comment.
function dumpObjects() {
  return readSql('schema_dump.sql').split(/\n--\n-- (?=Name: )/).slice(1).map((chunk) => {
    const [header, ...body] = chunk.split('\n');
    const [, name, type, schema] = /^Name: (.*); Type: (.*); Schema: (.*); Owner: /.exec(header);
    return { name, type, schema, sql: body.join('\n').replace(/^--\n/, '').replace(/\n--\n-- PostgreSQL database dump complete[\s\S]*$/, '\n') };
  });
}

// What a new Supabase project provides before any project SQL runs.
function supabaseStub(objects) {
  const auth = objects.filter(({ schema, type, name }) => schema === 'auth' && (
    (type === 'TABLE' && ['users', 'audit_log_entries'].includes(name))
    || (type === 'FUNCTION' && ['jwt()', 'role()', 'uid()'].includes(name))
    || (type === 'CONSTRAINT' && ['users users_pkey', 'audit_log_entries audit_log_entries_pkey'].includes(name))
    || (type === 'ROW SECURITY' && name === 'users')));
  return `
    create role anon nologin; create role authenticated nologin;
    create role service_role nologin bypassrls; create role supabase_auth_admin nologin;
    create schema auth authorization supabase_auth_admin; create schema extensions;
    grant usage on schema auth, extensions, public to anon, authenticated, service_role;
    create extension vector with schema public;
    create extension pgcrypto with schema extensions;
    alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
    ${auth.map((object) => object.sql).join('\n')}`;
}

function legacyPublicSchema(objects) {
  return 'set check_function_bodies = false;\n' + objects
    .filter(({ schema, type, name }) => (schema === 'public' && !type.includes('ACL')) || name === 'users on_auth_user_created')
    .map((object) => object.sql).join('\n');
}

/**
 * from 'empty': new Supabase project, no project SQL.
 * from 'baseline': baseline/public_schema.sql, as in a new installation.
 * from 'history': March 2026 dump followed by every migration older than 2026-12-23.
 * from 'production': same, without the migrations production never received.
 */
async function createDatabase({ from = 'baseline', migrations = NEW_MIGRATIONS } = {}) {
  const db = new PGlite({ extensions: { vector, pg_trgm, pgcrypto } });
  try {
    const objects = dumpObjects();
    await db.exec(supabaseStub(objects));
    if (from === 'baseline') await db.exec(readSql('baseline/public_schema.sql'));
    if (from === 'history' || from === 'production') {
      await db.exec(legacyPublicSchema(objects));
      for (const file of HISTORICAL_MIGRATIONS) {
        if (from === 'production' && MISSING_IN_PRODUCTION.includes(file)) continue;
        await db.exec(readSql(file));
      }
      if (from === 'production') await db.exec('drop table public.search_feedback');
    }
    // pg_dump files clear these settings for the whole session.
    await db.exec('reset check_function_bodies');
    await db.exec("select set_config('search_path', '\"$user\", public', false)");
    for (const file of migrations) await db.exec(readSql(file));
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

async function seedAccounts(db) {
  for (const [id, email, role] of [[IDS.admin, 'chef@a.test', 'Admin'], [IDS.modo, 'modo@a.test', 'Modo'], [IDS.user, 'membre@a.test', 'User']]) {
    await db.query('insert into auth.users(id, email) values ($1, $2)', [id, email]);
    await db.query('update public.profiles set role = $2::public.role_type where id = $1', [id, role]);
  }
}

async function seedCatalogue(db) {
  await db.exec(`
    insert into public.mangas(slug, titre, enabled) values ('one-piece', 'One Piece', true), ('hidden', 'Masquée', false);
    insert into public.tomes(numero, manga_id) values (1, 1), (2, 1), (1, 2);
    insert into public.chapitres(id_tome, numero) values (1, 1), (2, 2), (3, 1);
    insert into public.pages(id_chapitre, numero_page, url_image) values
      (1, 1, 'r2://pages/1'), (1, 2, 'r2://pages/2'), (2, 1, 'r2://pages/3'), (3, 1, 'r2://pages/4');`);
}

// Runs like PostgREST: one transaction, switched role, JWT claims in settings.
function as(db, role, sub, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role, ...(sub && { sub }) })]);
    await tx.exec(`set local role ${role}`);
    return (await tx.query(sql, params)).rows;
  });
}

async function rpc(db, name, args) {
  const keys = Object.keys(args);
  const rows = await as(db, 'service_role', null,
    `select public.${name}(${keys.map((key, index) => `${key} => $${index + 1}`).join(', ')}) as result`, Object.values(args));
  return rows[0].result;
}

module.exports = { IDS, MIGRATIONS, NEW_MIGRATIONS, PRODUCTION_PASTE_ORDER, SQL_DIR, as, createDatabase, readSql, rpc, seedAccounts, seedCatalogue };
