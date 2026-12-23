const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { MIGRATIONS, NEW_MIGRATIONS, PRODUCTION_PASTE_ORDER, SQL_DIR, createDatabase, readSql } = require('./helpers/database');

// Everything that defines the behaviour of the public schema, one line per object.
async function schemaLines(db) {
  const { rows } = await db.query(`
    with own as (
      select oid from pg_proc p where pronamespace = 'public'::regnamespace
        and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
    ), acl as (
      select 'table ' || relname as object, relacl as acl from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'v', 'S')
      union all select 'function ' || oid::regprocedure, proacl from pg_proc where oid in (select oid from own)
      union all select 'default ' || coalesce(defaclnamespace::regnamespace::text, '') || defaclobjtype::text, defaclacl from pg_default_acl
    )
    select format('column %s.%s %s notnull=%s generated=%s default=%s', attrelid::regclass, attname, format_type(atttypid, atttypmod),
      attnotnull, attgenerated, pg_get_expr(adbin, adrelid)) as line
    from pg_attribute join pg_class c on c.oid = attrelid left join pg_attrdef on adrelid = attrelid and adnum = attnum
    where relnamespace = 'public'::regnamespace and relkind in ('r', 'v') and attnum > 0 and not attisdropped
    union all select format('constraint %s %s %s valid=%s', conrelid::regclass, conname, pg_get_constraintdef(oid), convalidated)
      from pg_constraint where connamespace = 'public'::regnamespace and contype <> 'n'
    union all select 'index ' || indexdef from pg_indexes where schemaname = 'public'
    union all select 'function ' || pg_get_functiondef(oid) from own
    union all select 'trigger ' || pg_get_triggerdef(oid) || ' enabled=' || tgenabled::text from pg_trigger where not tgisinternal
    union all select format('policy %s %s %s %s %s %s', tablename, policyname, roles, cmd, qual, with_check) from pg_policies where schemaname = 'public'
    union all select format('rls %s %s', relname, relrowsecurity) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
    union all select format('view %s %s', viewname, definition) from pg_views where schemaname = 'public'
    union all select format('acl %s %s %s', object, case when grantee = 0 then 'public' else grantee::regrole::text end, privilege_type)
      from acl cross join lateral aclexplode(acl) where grantee <> 'postgres'::regrole`);
  // The OCR export views were created with "select *", before or after texte_recherche
  // existed depending on the path. No exporter reads this column.
  return rows.map(({ line }) => (line.startsWith('view ') ? line.replace(/ +texte_recherche,\n/, '') : line))
    .filter((line) => !/^column ocr_\w+\.texte_recherche /.test(line)).sort();
}

function assertSameSchema(actual, expected, message) {
  assert.deepEqual({
    extra: actual.filter((line) => !expected.includes(line)),
    missing: expected.filter((line) => !actual.includes(line)),
  }, { extra: [], missing: [] }, message);
}

const applied = async (db) => (await db.query('select filename from public.schema_migrations order by filename')).rows.map((row) => row.filename);

test('migrations.json lists every dated SQL file exactly once', () => {
  const files = fs.readdirSync(SQL_DIR).filter((file) => /^\d{4}-\d{2}-\d{2}_.*\.sql$/.test(file));
  assert.deepEqual([...MIGRATIONS].sort(), files.sort());
  for (const { supersededBy } of JSON.parse(readSql('migrations.json'))) {
    if (supersededBy) assert.ok(files.includes(supersededBy), supersededBy);
  }
});

test('the reference schema equals the March 2026 dump plus every older migration', async () => {
  const history = await createDatabase({ from: 'history', migrations: [] });
  const baseline = await createDatabase({ migrations: [] });
  try {
    assertSameSchema(await schemaLines(baseline), await schemaLines(history));
  } finally { await history.close(); await baseline.close(); }
});

test('production after the paste sequence equals a new installation, and running the files again changes nothing', async () => {
  const installation = await createDatabase();
  const production = await createDatabase({ from: 'production', migrations: PRODUCTION_PASTE_ORDER });
  try {
    const expected = await schemaLines(installation);
    assertSameSchema(await schemaLines(production), expected);
    assert.deepEqual(await applied(installation), [...MIGRATIONS].sort());
    assert.deepEqual(await applied(production), [...MIGRATIONS].sort());

    for (const file of NEW_MIGRATIONS) {
      await production.exec(readSql(file));
      assertSameSchema(await schemaLines(production), expected, file);
    }
  } finally { await installation.close(); await production.close(); }
});

test('a migration that never ran is left out of the register', async () => {
  const db = await createDatabase({ from: 'production' });
  try {
    const missing = MIGRATIONS.filter((file) => !['2026-07-01_add_training_jobs.sql', '2026-08-01_add_resumable_chapter_imports.sql'].includes(file));
    assert.deepEqual(await applied(db), missing.sort());
  } finally { await db.close(); }
});
