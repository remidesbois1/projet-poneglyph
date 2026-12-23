const assert = require('node:assert/strict');
const test = require('node:test');
const { mapBubbleMutationError } = require('../src/utils/bubblePermissions');
const { IDS, createDatabase, rpc, seedAccounts, seedCatalogue } = require('./helpers/database');
const { buildApp, serve, stubDatabase } = require('./helpers/routeHarness');

const PAGE_STATUSES = ['not_started', 'in_progress', 'pending_review', 'completed'];
const OPEN_PAGES = ['not_started', 'in_progress'];

test('mutation errors expose stable status codes without leaking unknown failures', () => {
  assert.equal(mapBubbleMutationError({ code: 'P0002' }, 'fallback').status, 404);
  assert.equal(mapBubbleMutationError({ code: '42501' }, 'fallback').status, 403);
  assert.equal(mapBubbleMutationError({ code: '55000' }, 'fallback').status, 409);
  assert.equal(mapBubbleMutationError({ code: '22023' }, 'fallback').status, 400);
  assert.deepEqual(mapBubbleMutationError({ code: 'XX000', message: 'database secret' }, 'fallback'), {
    status: 500,
    message: 'fallback',
  });
});

test('PostgreSQL decides who may create, edit, delete and submit', async (t) => {
  const db = await createDatabase();
  t.after(() => db.close());
  await seedAccounts(db);
  await seedCatalogue(db);
  // The cases below are states reached by moderation: they are written without going through its guard.
  await db.exec('alter table public.bulles disable trigger user');
  await db.query(
    'insert into public.bulles(id_page, id_user_createur, x, y, w, h, texte_propose, "order") values (1, $1, 0, 0, 10, 10, \'A\', 1)',
    [IDS.user]
  );
  const setState = async (pageStatus, bubbleStatus = 'Proposé', owner = IDS.user) => {
    await db.query('update public.pages set statut = $1::public.page_status where id = 1', [pageStatus]);
    await db.query('update public.bulles set statut = $1::public.statut_bulle, id_user_createur = $2 where id = 1', [bubbleStatus, owner]);
  };
  const canEdit = (actor, bubble = 1) => rpc(db, 'can_edit_bubble', { p_actor_id: actor, p_bubble_id: bubble, p_page_id: 1 });

  await t.test('only an Admin adds bubbles to a page sent for review or completed', async () => {
    for (const status of PAGE_STATUSES) {
      await setState(status);
      assert.equal(await canEdit(IDS.admin, null), true, status);
      assert.equal(await canEdit(IDS.modo, null), OPEN_PAGES.includes(status), status);
      assert.equal(await canEdit(IDS.user, null), OPEN_PAGES.includes(status), status);
      assert.equal(await canEdit('99999999-9999-4999-8999-999999999999', null), false, status);
    }
  });

  await t.test('a proposed bubble is edited by its author, then by the staff until the page is completed', async () => {
    for (const status of PAGE_STATUSES) {
      await setState(status, 'Proposé', IDS.user);
      assert.equal(await canEdit(IDS.admin), true, status);
      assert.equal(await canEdit(IDS.modo), status !== 'completed', status);
      assert.equal(await canEdit(IDS.user), OPEN_PAGES.includes(status), status);
      await setState(status, 'Proposé', IDS.modo);
      assert.equal(await canEdit(IDS.user), false, `${status}, someone else's bubble`);
    }
  });

  await t.test('only an Admin edits a moderated bubble', async () => {
    for (const bubbleStatus of ['Validé', 'Rejeté']) {
      await setState('in_progress', bubbleStatus);
      assert.deepEqual([await canEdit(IDS.admin), await canEdit(IDS.modo), await canEdit(IDS.user)], [true, false, false]);
    }
  });

  await t.test('a moderator cannot delete the bubble of someone else, its author can', async () => {
    const remove = (actor) => rpc(db, 'delete_editable_bubble', { p_actor_id: actor, p_bubble_id: 1 });
    await setState('in_progress');
    await assert.rejects(remove(IDS.modo), { code: '42501' });
    await setState('in_progress', 'Validé');
    await assert.rejects(remove(IDS.user), { code: '55000' });
    await setState('in_progress');
    await remove(IDS.user);
    assert.equal((await db.query('select 1 from public.bulles')).rows.length, 0);
  });

  await t.test('the staff submits an open page, even without text', async () => {
    const submit = (actor) => rpc(db, 'submit_page_for_review', { p_actor_id: actor, p_page_id: 1 });
    await setState('in_progress');
    await assert.rejects(submit(IDS.user), { code: '42501' });
    await submit(IDS.modo);
    assert.equal((await db.query('select statut from public.pages where id = 1')).rows[0].statut, 'pending_review');
    await assert.rejects(submit(IDS.admin), { code: '55000' });
  });
});

test('the routes let the database decide, for the account of the token', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const calls = [];
  const database = stubDatabase(({ table, rpc: name, args }) => {
    if (name) {
      calls.push([name, args.p_actor_id]);
      return { error: { code: '42501', message: 'Refus de la base.' } };
    }
    return table === 'bulles' ? { data: { id_page: 1, x: 0, y: 0, w: 1, h: 1 } } : undefined;
  });
  await serve(buildApp({ database }), async (origin) => {
    for (const [method, path, role, name, body] of [
      ['PUT', '/api/bulles/1', 'User', 'update_editable_bubble', { texte_propose: 'Bonjour' }],
      ['DELETE', '/api/bulles/1', 'User', 'delete_editable_bubble'],
      ['PUT', '/api/bulles/1/validate', 'Modo', 'moderate_proposed_bubble'],
      ['PUT', '/api/bulles/1/reject', 'Modo', 'moderate_proposed_bubble', {}],
      ['PUT', '/api/pages/1/submit-review', 'User', 'submit_page_for_review'],
    ]) {
      calls.length = 0;
      const response = await fetch(origin + path, {
        method,
        headers: { authorization: `Bearer ${role}`, 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      assert.equal(response.status, 403, path);
      assert.equal((await response.json()).error, 'Refus de la base.');
      assert.deepEqual(calls, [[name, `${role.toLowerCase()}-id`]]);
    }
  });
});
