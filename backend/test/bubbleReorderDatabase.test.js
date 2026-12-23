const assert = require('node:assert/strict');
const test = require('node:test');
const { IDS, createDatabase, rpc, seedAccounts, seedCatalogue } = require('./helpers/database');

test('reordering follows the role and the page status, and stores a complete order or nothing', async () => {
  const db = await createDatabase();
  try {
    await seedAccounts(db);
    await seedCatalogue(db);
    const { rows: [{ id: first }, { id: second }] } = await db.query(`insert into public.bulles(id_page, id_user_createur, x, y, w, h, texte_propose, "order")
      values (1, $1, 0, 0, 5, 5, 'a', 1), (1, $1, 0, 0, 5, 5, 'b', 2) returning id`, [IDS.user]);
    const reorder = (actor, ids = [second, first]) => rpc(db, 'reorder_page_bubbles', {
      p_page_id: 1, p_actor_id: actor, p_bubbles: JSON.stringify(ids.map((id, index) => ({ id, order: index + 1 }))),
    });
    const order = async () => (await db.query('select id from public.bulles where id_page = 1 order by "order"')).rows.map((row) => row.id);
    const setPage = (status) => db.query('update public.pages set statut = $1 where id = 1', [status]);

    await setPage('pending_review');
    await reorder(IDS.modo);
    assert.deepEqual(await order(), [second, first]);
    await assert.rejects(reorder(IDS.user), { code: '42501' });
    await assert.rejects(reorder(IDS.admin, [first]), { code: '22023' });
    await assert.rejects(reorder(IDS.admin, [first, first]), { code: '22023' });
    assert.deepEqual(await order(), [second, first]);

    await setPage('completed');
    await assert.rejects(reorder(IDS.modo), { code: '42501' });
    await reorder(IDS.admin, [first, second]);
    assert.deepEqual(await order(), [first, second]);

    await setPage('in_progress');
    await reorder(IDS.user);
    await db.query("update public.bulles set statut = 'Validé' where id = $1", [first]);
    await assert.rejects(reorder(IDS.user), { code: '42501' });
    await db.query("insert into public.bulles(id_page, id_user_createur, x, y, w, h, texte_propose) values (2, $1, 0, 0, 5, 5, 'c')", [IDS.user]);
    await assert.rejects(reorder(IDS.admin, [first, second, 3]), { code: '22023' }, 'a bubble of another page is refused');
  } finally { await db.close(); }
});
