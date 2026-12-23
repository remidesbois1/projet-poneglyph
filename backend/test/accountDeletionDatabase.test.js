const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { IDS, as, createDatabase, rpc, seedAccounts, seedCatalogue } = require('./helpers/database');

test('deleting an account keeps the contributions and leaves no trace of the person', async () => {
  const db = await createDatabase();
  try {
    await seedAccounts(db);
    await seedCatalogue(db);
    const second = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    await db.query('insert into auth.users(id, email) values ($1, $2)', [second, 'chef2@a.test']);
    await db.query("update public.profiles set role = 'Admin' where id = $1", [second]);

    // The second Admin leaves rows in every kind of table.
    const { after: bubble } = await rpc(db, 'create_editable_bubble', { p_actor_id: second, p_page_id: 1, p_x: 0, p_y: 0, p_w: 5, p_h: 5, p_text: 'Texte' });
    await rpc(db, 'moderate_proposed_bubble', { p_actor_id: IDS.modo, p_bubble_id: bubble.id, p_decision: 'validate' });
    await db.query("insert into public.bubble_history(bubble_id, user_id, action, new_data) values ($1, $2, 'create', $3)", [bubble.id, second, JSON.stringify(bubble)]);
    const importKey = 'same-key-123';
    for (const actor of [second, IDS.admin]) {
      await db.query(`insert into public.chapter_import_jobs(idempotency_key, request_hash, created_by, tome_id, chapter_number, chapter_title,
        archive_bucket, archive_key, archive_sha256, archive_bytes, total_entries, total_pages, status)
        values ($1, repeat('a', 64), $2, 1, 5, 'Titre', 'b', '_chapter-imports/' || gen_random_uuid() || '/source.cbz', repeat('a', 64), 1, 1, 1, 'cancelled')`, [importKey, actor]);
    }
    const job = crypto.randomUUID();
    await db.query("insert into public.ocr_batch_jobs(id, chapter_id, created_by, operation_key, request_hash, status, payload) values ($1, 1, $2, $1, 'h', 'running', $3)", [job, second, JSON.stringify({ actor: second })]);
    await db.query("insert into auth.audit_log_entries(id, payload) values (gen_random_uuid(), $1), (gen_random_uuid(), $2)", [JSON.stringify({ actor_id: second, actor_username: 'chef2@a.test' }), JSON.stringify({ actor_id: IDS.user })]);

    await assert.rejects(as(db, 'authenticated', IDS.user, 'select public.anonymize_and_delete_user($1)', [second]), { code: '42501' });
    await assert.rejects(db.query('delete from auth.users where id = $1', [second]), { code: '23503' }, 'a plain deletion is refused');
    const result = await rpc(db, 'anonymize_and_delete_user', { p_user: second });
    assert.equal(result.deleted, second);
    assert.equal(result.reassigned['bulles.id_user_createur'], 1);

    assert.deepEqual((await db.query('select id_user_createur, texte_propose, statut from public.bulles')).rows,
      [{ id_user_createur: IDS.ghost, texte_propose: 'Texte', statut: 'Validé' }]);
    const { rows: tables } = await db.query("select oid::regclass::text as name from pg_class where relnamespace in ('public'::regnamespace, 'auth'::regnamespace) and relkind = 'r'");
    for (const { name } of tables) {
      const { rows } = await db.query(`select 1 from ${name} t where t::text like '%${second}%' or t::text like '%chef2@%'`);
      assert.equal(rows.length, 0, name);
    }
    assert.equal((await db.query('select count(*)::int as n from public.chapter_import_jobs where created_by = $1', [IDS.ghost])).rows[0].n, 1);
    await assert.rejects(db.query("update public.bulles set texte_propose = 'x'"), { code: '55000' }, 'the guard is active again');

    await assert.rejects(rpc(db, 'anonymize_and_delete_user', { p_user: IDS.admin }), { code: '55000' });
    await assert.rejects(rpc(db, 'anonymize_and_delete_user', { p_user: IDS.ghost }), { code: '22023' });
    await assert.rejects(rpc(db, 'anonymize_and_delete_user', { p_user: second }), { code: 'P0002' });
  } finally { await db.close(); }
});
