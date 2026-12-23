const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { IDS, NEW_MIGRATIONS, as, createDatabase, readSql, rpc, seedAccounts, seedCatalogue } = require('./helpers/database');

const addBubble = async (db, page, text, { status = 'Proposé', author = IDS.user, x = 0, w = 10 } = {}) => (await db.query(
  `insert into public.bulles(id_page, id_user_createur, x, y, w, h, texte_propose, statut, "order")
   values ($1, $2, $3, 0, $4, 10, $5, $6, 1) returning id`, [page, author, x, w, text, status])).rows[0].id;

test('existing rows are repaired: string descriptions, boxes outside the page', async () => {
  const db = await createDatabase({ from: 'production', migrations: NEW_MIGRATIONS.slice(0, 3) });
  try {
    await seedAccounts(db);
    await seedCatalogue(db);
    const page = { content: 'Luffy sourit', metadata: { arc: 'East Blue', characters: ['Luffy'] } };
    const store = (id, value) => db.query(`update public.pages set description = $2::jsonb, description_model = 'astra', description_prompt_version = 2, description_generated_at = now(),
      embedding_voyage = array_fill(0.1, array[1024])::public.vector, embedding_gemini = array_fill(0.1, array[3072])::public.halfvec where id = $1`, [id, value]);
    await store(1, JSON.stringify(JSON.stringify(page)));
    await store(2, JSON.stringify(JSON.stringify(JSON.stringify(page))));
    await store(3, JSON.stringify('Texte libre, pas du JSON'));
    await store(4, '""');
    const cut = await addBubble(db, 1, 'Bord', { status: 'Validé', x: -13, w: 179 });

    await db.exec(readSql('2026-12-23_04_integrity.sql'));

    const { rows } = await db.query('select description, description_model from public.pages order by id');
    assert.deepEqual(rows.map((row) => row.description), [page, page,
      { content: 'Texte libre, pas du JSON', metadata: { arc: '', characters: [] } }, null]);
    assert.ok(rows.every((row) => row.description_model === 'astra'), 'the provenance is kept');
    assert.deepEqual((await db.query('select x, w, statut from public.bulles where id = $1', [cut])).rows, [{ x: 0, w: 166, statut: 'Validé' }]);
    assert.deepEqual((await db.query('select user_id, old_data from public.bubble_history where bubble_id = $1', [cut])).rows,
      [{ user_id: null, old_data: { x: -13, y: 0, w: 179, h: 10 } }]);

    await assert.rejects(db.query("update public.pages set description = '\"texte\"' where id = 1"), { code: '23514' });
    await db.query('update public.pages set description = $1 where id = 1', [JSON.stringify({ content: 'autre' })]);
    assert.equal((await db.query('select description_model from public.pages where id = 1')).rows[0].description_model, null, 'the provenance trigger is active again');
    await assert.rejects(db.query('update public.bulles set x = 5 where id = $1', [cut]), { code: '55000' });
  } finally { await db.close(); }
});

test('the history survives deletions and names their author', async () => {
  const db = await createDatabase();
  try {
    await seedAccounts(db);
    await seedCatalogue(db);
    const single = await addBubble(db, 1, 'Seule');
    const bulk = [await addBubble(db, 1, 'Une'), await addBubble(db, 2, 'Deux', { status: 'Validé' })];
    const cascaded = await addBubble(db, 3, 'Trois');
    await db.query("insert into public.bubble_history(bubble_id, user_id, action) values ($1, $2, 'create')", [single, IDS.user]);
    await db.exec("update public.pages set statut = 'completed' where id = 2");

    await rpc(db, 'delete_editable_bubble', { p_actor_id: IDS.user, p_bubble_id: single });
    await assert.rejects(rpc(db, 'delete_page_bubbles', { p_actor_id: IDS.modo, p_page_ids: [1, 2] }), { code: '42501' });
    await assert.rejects(rpc(db, 'delete_page_bubbles', { p_actor_id: IDS.admin, p_page_ids: [999] }), { code: 'P0002' });
    assert.equal(await rpc(db, 'delete_page_bubbles', { p_actor_id: IDS.admin, p_page_ids: [1, 2] }), 2);
    await as(db, 'service_role', null, 'delete from public.chapitres where id = 2');

    const { rows } = await db.query("select bubble_id, user_id, old_data ->> 'texte_propose' as text from public.bubble_history where action = 'delete' order by bubble_id");
    assert.deepEqual(rows, [
      { bubble_id: single, user_id: IDS.user, text: 'Seule' },
      { bubble_id: bulk[0], user_id: IDS.admin, text: 'Une' },
      { bubble_id: bulk[1], user_id: IDS.admin, text: 'Deux' },
      { bubble_id: cascaded, user_id: null, text: 'Trois' },
    ]);
    assert.equal((await db.query("select 1 from public.bubble_history where action = 'create' and bubble_id = $1", [single])).rows.length, 1);
    assert.deepEqual((await db.query('select statut from public.pages where id in (1, 2)')).rows, [{ statut: 'not_started' }, { statut: 'not_started' }]);
  } finally { await db.close(); }
});

test('an Admin can still correct and reorder validated bubbles once texte_recherche exists', async () => {
  const db = await createDatabase();
  try {
    await seedAccounts(db);
    await seedCatalogue(db);
    const first = await addBubble(db, 1, 'Un', { status: 'Validé' });
    const second = await addBubble(db, 1, 'Deux', { status: 'Validé' });
    await db.exec("update public.pages set statut = 'completed' where id = 1");

    const { after } = await rpc(db, 'update_editable_bubble', { p_actor_id: IDS.admin, p_bubble_id: first, p_patch: JSON.stringify({ texte_propose: 'Corrigé' }) });
    assert.equal(after.texte_recherche, 'corrige');
    await rpc(db, 'reorder_page_bubbles', { p_page_id: 1, p_actor_id: IDS.admin, p_bubbles: JSON.stringify([{ id: second, order: 1 }, { id: first, order: 2 }]) });
    assert.deepEqual((await db.query('select id from public.bulles order by "order"')).rows, [{ id: second }, { id: first }]);
    await assert.rejects(rpc(db, 'update_editable_bubble', { p_actor_id: IDS.modo, p_bubble_id: first, p_patch: JSON.stringify({ texte_propose: 'Non' }) }), { code: '55000' });
  } finally { await db.close(); }
});

test('two addresses with the same prefix can both sign up, with a username that reveals neither', async () => {
  const db = await createDatabase();
  try {
    await db.query("insert into auth.users(id, email) values ($1, 'contact@a.test'), ($2, 'contact@b.test')", [IDS.user, IDS.modo]);
    const { rows } = await db.query('select username, role from public.profiles where id in ($1, $2)', [IDS.user, IDS.modo]);
    assert.equal(new Set(rows.map((row) => row.username)).size, 2);
    assert.ok(rows.every((row) => row.role === 'User' && !row.username.includes('contact')));
  } finally { await db.close(); }
});

test('a chapter or a volume can be deleted with its OCR batches, unless one is being worked on', async () => {
  const db = await createDatabase();
  try {
    await seedAccounts(db);
    await seedCatalogue(db);
    const addBatch = async (chapter, sourcePage, bubble) => {
      const [job, page, region, task, attempt] = Array.from({ length: 5 }, () => crypto.randomUUID());
      const add = (table, columns, values) => db.query(`insert into public.ocr_batch_${table}(${columns}) values (${values.map((_, index) => `$${index + 1}`).join(', ')})`, values);
      await add('jobs', 'id, chapter_id, created_by, operation_key, request_hash, status, payload', [job, chapter, IDS.admin, job, 'h', 'running', '{}']);
      await add('pages', 'id, job_id, source_page_id, image_ref, baseline, baseline_status, payload', [page, job, sourcePage, 'r2://x', '[]', 'not_started', '{}']);
      await add('regions', 'id, job_id, page_id, payload', [region, job, page, '{}']);
      await add('tasks', 'id, job_id, page_id, region_id, payload', [task, job, page, region, '{"identity":"t"}']);
      await add('attempts', 'id, job_id, page_id, region_id, task_id, payload', [attempt, job, page, region, task, '{"attempt":1}']);
      await add('predictions', 'id, job_id, page_id, region_id, task_id, attempt_id, payload', [crypto.randomUUID(), job, page, region, task, attempt, '{}']);
      await add('decisions', 'id, job_id, page_id, region_id, payload', [crypto.randomUUID(), job, page, region, '{}']);
      await add('events', 'job_id, operation_key, request_hash, actor_id, event_type, revision', [job, crypto.randomUUID(), 'h', IDS.admin, 'apply', 1]);
      await add('publications', 'job_id, page_id, region_id, bubble_id, provenance', [job, page, region, bubble, 'confirmed']);
      return job;
    };
    const bubble = await addBubble(db, 1, 'Publiée', { status: 'Validé' });
    const active = await addBatch(1, 1, bubble);
    await addBatch(2, 3, await addBubble(db, 3, 'Autre'));
    const remaining = async () => (await db.query(`select ${['jobs', 'pages', 'regions', 'tasks', 'attempts', 'predictions', 'decisions', 'events', 'publications']
      .map((table) => `(select count(*)::int from public.ocr_batch_${table}) as ${table}`).join(', ')}`)).rows[0];

    await db.query("update public.ocr_batch_jobs set lease_owner = id, lease_until = now() + interval '1 minute' where id = $1", [active]);
    await assert.rejects(as(db, 'service_role', null, 'delete from public.chapitres where id = 1'), { code: '23503' });
    assert.equal((await db.query('select 1 from public.pages where id_chapitre = 1')).rows.length, 2, 'nothing is half deleted');

    await db.query("update public.ocr_batch_jobs set lease_until = now() - interval '1 second' where id = $1", [active]);
    await as(db, 'service_role', null, 'delete from public.chapitres where id = 1');
    assert.ok(Object.values(await remaining()).every((count) => count === 1), 'the other chapter keeps its batch');
    assert.equal((await db.query("select 1 from public.bubble_history where action = 'delete' and bubble_id = $1", [bubble])).rows.length, 1);

    await as(db, 'service_role', null, 'delete from public.tomes where id = 2');
    assert.ok(Object.values(await remaining()).every((count) => count === 0));
  } finally { await db.close(); }
});
