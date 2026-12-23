const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const admin = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const modo = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const user = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

test('Admin creates, reorders, edits and deletes across all page/bubble statuses; overrides remain scoped', async () => {
  const db = new PGlite();
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, 'postgres/ocr_batch_setup.sql'), 'utf8'));
    for (const file of ['2026-08-01_lock_moderated_bubble_mutations.sql', '2026-08-01_secure_bubble_reordering.sql',
      '2026-09-05_allow_textless_page_review.sql', '2026-09-06_review_bubble_order.sql', '2026-10-24_add_ocr_batches.sql',
      '2026-10-25_admin_ocr_workflow.sql', '2026-10-25_ocr_review_preferences.sql', '2026-10-25_admin_annotation_permissions.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../sql', file), 'utf8'));
    }
    await db.query("insert into profiles values($1,'Admin'),($2,'Modo'),($3,'User')", [admin, modo, user]);
    await db.exec("insert into chapitres values(1); insert into pages values(1,1,1,'private','in_progress',null)");
    await db.query(`insert into bulles(id_page,id_user_createur,x,y,w,h,texte_propose,"order")
      values(1,$1,0,0,10,10,'Validé',1),(1,$1,10,10,10,10,'Rejeté',2),(1,$1,20,20,10,10,'Proposé',3)`, [user]);
    await db.exec("update bulles set statut='Validé',validated_at=now() where id=1; update bulles set statut='Rejeté' where id=2");
    const create = actor => db.query('select public.create_editable_bubble($1,1,30,30,10,10,$2,null) result', [actor, 'Ajout']);
    const rows = async () => (await db.query('select * from bulles order by "order",id')).rows;
    const reorder = (actor, list) => db.query('select public.reorder_page_bubbles(1,$1,$2)', [actor, JSON.stringify(list)]);
    const list = bubbles => bubbles.map((bubble, index) => ({ id: bubble.id, order: index + 1 }));

    for (const status of ['not_started', 'in_progress', 'pending_review', 'completed']) {
      await db.query('update pages set statut=$1', [status]);
      if (['pending_review', 'completed'].includes(status)) {
        await assert.rejects(create(modo), /ne peut plus recevoir/);
        await assert.rejects(create(user), /ne peut plus recevoir/);
      }
      const added = (await create(admin)).rows[0].result.after;
      assert.equal(added.statut, 'Proposé');
      assert.equal(added.id_user_createur, admin);
      const before = await rows();
      await reorder(admin, list([...before].reverse()));
      assert.deepEqual((await rows()).map(b => b.id), before.map(b => b.id).reverse());
      for (const bubble of before) {
        const after = (await rows()).find(b => b.id === bubble.id);
        for (const key of Object.keys(bubble).filter(key => key !== 'order')) assert.deepEqual(after[key], bubble[key]);
      }
      assert.equal((await db.query('select statut from pages')).rows[0].statut, status === 'not_started' ? 'in_progress' : status);
      // Exceptions must not remain active after the RPC returns, even within this session.
      await assert.rejects(db.exec('update bulles set "order"=99 where id=1'), /immuable/);
      const countBefore = (await db.query('select count(*)::int n from admin_bubble_audit')).rows[0].n;
      await assert.rejects(reorder(admin, list((await rows()).slice(1))), /toutes les bulles/);
      assert.equal((await db.query('select count(*)::int n from admin_bubble_audit')).rows[0].n, countBefore);
      if (status === 'completed') {
        await assert.rejects(reorder(modo, list(await rows())), /ne peut plus être réordonnée/);
        await assert.rejects(reorder(user, list(await rows())), /ne peut plus être réordonnée/);
        await assert.rejects(db.query(`insert into bulles(id_page,id_user_createur,x,y,w,h,texte_propose,"order")
          values(1,$1,0,0,10,10,'Bypass',8)`, [admin]), /ne peut plus recevoir/);
        await db.query('select public.update_editable_bubble($1,1,$2)', [admin, JSON.stringify({ texte_propose: 'Corrigé', w: 12 })]);
        assert.equal((await db.query('select texte_propose from bulles where id=1')).rows[0].texte_propose, 'Corrigé');
        await assert.rejects(db.query('select public.delete_editable_bubble($1,1)', [modo]), /supprimée/);
        await db.query('select public.delete_editable_bubble($1,1)', [admin]);
        assert.equal((await db.query('select count(*)::int n from bulles where id=1')).rows[0].n, 0);
      }
    }
    const audit = (await db.query('select * from admin_bubble_audit')).rows;
    assert.equal(audit.filter(e => e.operation === 'create').length, 4);
    assert.ok(audit.some(e => e.operation === 'reorder' && e.before_data.statut === 'Validé'));
    assert.ok(audit.some(e => e.operation === 'reorder' && e.before_data.statut === 'Rejeté'));
    assert.equal(audit.filter(e => e.operation === 'delete').length, 1);
    for (const signature of ['create_editable_bubble(uuid,bigint,integer,integer,integer,integer,text,integer)',
      'reorder_page_bubbles(bigint,uuid,jsonb)']) {
      assert.equal((await db.query('select has_function_privilege($1,$2,$3) allowed', ['authenticated', `public.${signature}`, 'execute'])).rows[0].allowed, false);
    }
    assert.equal((await db.query('select can_edit_bubble($1,999,1) allowed', [admin])).rows[0].allowed, false);
    assert.equal((await db.query('select can_edit_bubble($1,null,999) allowed', [admin])).rows[0].allowed, false);
  } finally {
    await db.close();
  }
});
