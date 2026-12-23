const assert = require('node:assert/strict');
const test = require('node:test');
const { IDS, PRODUCTION_PASTE_ORDER, as, createDatabase, readSql, seedAccounts, seedCatalogue } = require('./helpers/database');

const COMMANDS = ['select', 'insert', 'update', 'delete', 'truncate'];
const CATALOGUE = ['chapitres', 'mangas', 'tomes'];
const denied = (promise) => assert.rejects(promise, { code: '42501' });

test('before the migrations a member can become Admin and anyone can list e-mails; file 01 alone closes both', async () => {
  const db = await createDatabase({ from: 'production', migrations: [] });
  try {
    await seedAccounts(db);
    const promote = () => as(db, 'authenticated', IDS.user, "update public.profiles set role = 'Admin' where id = $1 returning role", [IDS.user]);
    assert.deepEqual(await promote(), [{ role: 'Admin' }]);
    assert.equal((await as(db, 'anon', null, 'select email from public.profiles')).length, 3);

    await db.query("update public.profiles set role = 'User' where id = $1", [IDS.user]);
    await db.exec(readSql('2026-12-23_01_lock_profiles.sql'));

    await denied(promote());
    await denied(as(db, 'authenticated', IDS.user, "update public.profiles set username = 'x' where id = $1", [IDS.user]));
    await denied(as(db, 'anon', null, 'select id from public.profiles'));
    await denied(as(db, 'authenticated', IDS.user, 'select email from public.profiles'));
    assert.deepEqual(await as(db, 'authenticated', IDS.user, 'select id, role from public.profiles where id = $1', [IDS.user]), [{ id: IDS.user, role: 'User' }]);
    assert.deepEqual(await as(db, 'authenticated', IDS.user, 'select id from public.profiles'), [{ id: IDS.user }]);
    assert.deepEqual(await as(db, 'authenticated', IDS.admin, 'select public.is_admin() as admin, public.is_staff() as staff'), [{ admin: true, staff: true }]);
    assert.equal((await as(db, 'service_role', null, 'select id, role, email from public.profiles')).length, 3);
  } finally { await db.close(); }
});

for (const [label, options] of [
  ['new installation', {}],
  ['production after the paste sequence', { from: 'production', migrations: PRODUCTION_PASTE_ORDER }],
]) {
  test(`role x table x command matrix: ${label}`, async () => {
    const db = await createDatabase(options);
    try {
      const { rows } = await db.query(`
        select role, relname as relation, relkind::text as kind, relrowsecurity as rls,
          array(select command from unnest($1::text[]) command where has_table_privilege(role, c.oid, command)) as allowed
        from pg_class c cross join unnest(array['anon', 'authenticated', 'service_role']) role
        where relnamespace = 'public'::regnamespace and relkind in ('r', 'v')`, [COMMANDS]);
      assert.ok(rows.length > 60);
      for (const { role, relation, kind, rls, allowed } of rows) {
        if (role === 'service_role') {
          assert.ok(allowed.includes('select'), `${role} ${relation}`);
        } else {
          assert.deepEqual(allowed, CATALOGUE.includes(relation) ? ['select'] : [], `${role} ${relation}`);
          if (kind === 'r') assert.equal(rls, true, relation);
        }
      }
      const written = ['app_settings', 'banned_ips', 'bubble_history', 'bulles', 'chapitres', 'llm_prompts', 'mangas', 'model_versions', 'pages', 'tomes', 'training_jobs'];
      for (const row of rows.filter(({ role, relation }) => role === 'service_role' && written.includes(relation))) {
        assert.deepEqual(row.allowed, COMMANDS, row.relation);
      }

      const { rows: columns } = await db.query(`
        select role, attname as column, privilege from pg_attribute cross join unnest(array['anon', 'authenticated']) role
        cross join unnest(array['select', 'insert', 'update']) privilege
        where attrelid = 'public.profiles'::regclass and attnum > 0 and not attisdropped
          and has_column_privilege(role, attrelid, attnum, privilege) order by attnum`);
      assert.deepEqual(columns, ['id', 'role', 'username'].map((column) => ({ role: 'authenticated', column, privilege: 'select' })));

      const { rows: functions } = await db.query(`
        select p.proname as name, has_function_privilege('anon', p.oid, 'execute') as anon,
          has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
          has_function_privilege('service_role', p.oid, 'execute') as service
        from pg_proc p where pronamespace = 'public'::regnamespace
          and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')`);
      assert.deepEqual(functions.filter(({ anon }) => anon), []);
      assert.deepEqual(functions.filter(({ authenticated }) => authenticated).map(({ name }) => name).sort(), ['is_admin', 'is_staff']);
      assert.deepEqual(functions.filter(({ service }) => !service).map(({ name }) => name), []);
    } finally { await db.close(); }
  });
}

test('clients read the enabled catalogue only, the server keeps reading and writing', async () => {
  const db = await createDatabase();
  try {
    await seedAccounts(db);
    await seedCatalogue(db);
    for (const [role, id, expected] of [['anon', null, [1, 2, 2]], ['authenticated', IDS.user, [1, 2, 2]], ['authenticated', IDS.modo, [2, 3, 3]]]) {
      const [row] = await as(db, role, id, `select (select count(*)::int from public.mangas) as mangas,
        (select count(*)::int from public.tomes) as tomes, (select count(*)::int from public.chapitres) as chapitres`);
      assert.deepEqual(Object.values(row), expected, `${role} ${id}`);
    }
    await denied(as(db, 'authenticated', IDS.modo, 'delete from public.tomes'));
    await denied(as(db, 'authenticated', IDS.modo, 'delete from public.banned_ips'));
    await denied(as(db, 'authenticated', IDS.user, "insert into public.bubble_history(bubble_id, user_id, action) values (1, $1, 'validate')", [IDS.modo]));
    await denied(as(db, 'anon', null, 'select url_image from public.pages'));
    await denied(as(db, 'anon', null, 'select * from public.get_pending_bubbles(10, 0)'));

    const [bubble] = await as(db, 'service_role', null, `insert into public.bulles(id_page, id_user_createur, x, y, w, h, texte_propose)
      values (1, $1, 0, 0, 5, 5, 'Bonjour') returning id, texte_recherche`, [IDS.user]);
    assert.equal(bubble.texte_recherche, 'bonjour');
    assert.equal((await as(db, 'service_role', null, "select * from public.search_bulles('Bonjour', 10, 0)")).length, 0, 'proposed text stays out of the search');
  } finally { await db.close(); }
});

test('a later table or function is closed to clients unless a migration opens it', async () => {
  const db = await createDatabase();
  try {
    await db.exec('create table public.later(id int); create function public.later_function() returns int language sql as $$ select 1 $$;');
    for (const role of ['anon', 'authenticated']) {
      await denied(as(db, role, IDS.user, 'select * from public.later'));
      await denied(as(db, role, IDS.user, 'select public.later_function()'));
    }
    assert.deepEqual(await as(db, 'service_role', null, 'select public.later_function() as value'), [{ value: 1 }]);
    assert.deepEqual(await as(db, 'service_role', null, 'select * from public.later'), []);
  } finally { await db.close(); }
});
