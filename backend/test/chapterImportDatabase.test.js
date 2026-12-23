const assert = require('node:assert/strict');
const test = require('node:test');
const { IDS, PRODUCTION_PASTE_ORDER, createDatabase, rpc, seedAccounts, seedCatalogue } = require('./helpers/database');

test('an archive becomes a chapter through the real queue functions, on production after the paste sequence', async () => {
  const db = await createDatabase({ from: 'production', migrations: PRODUCTION_PASTE_ORDER });
  try {
    await seedAccounts(db);
    await seedCatalogue(db);
    const begin = (actor, title = 'Romance Dawn') => rpc(db, 'begin_chapter_import', {
      p_idempotency_key: 'import-0001', p_request_hash: 'a'.repeat(64), p_actor_id: actor, p_tome_id: 1, p_chapter_number: 7,
      p_chapter_title: title, p_archive_bucket: 'pages', p_archive_sha256: 'b'.repeat(64), p_archive_bytes: 1000, p_total_entries: 2, p_total_pages: 2,
    });
    await assert.rejects(begin(IDS.modo), { code: '42501' });
    const job = await begin(IDS.admin);
    assert.equal((await begin(IDS.admin)).id, job.id, 'a retry returns the same job');
    assert.equal(new Date(job.expires_at) - new Date(job.created_at), 3_600_000, 'an interrupted upload frees its chapter after one hour');

    await rpc(db, 'queue_chapter_import', { p_job_id: job.id, p_actor_id: IDS.admin });
    assert.equal((await rpc(db, 'claim_chapter_import', { p_worker_id: 'worker-1' })).id, job.id);
    assert.equal(await rpc(db, 'claim_chapter_import', { p_worker_id: 'worker-2' }), null, 'one worker at a time');

    const pages = JSON.stringify([1, 2].map((number) => ({
      numero_page: number, url_image: `r2://pages/_chapter-imports/${job.id}/pages/${number}.avif`, sha256: 'c'.repeat(64),
    })));
    await rpc(db, 'update_chapter_import_progress', { p_job_id: job.id, p_worker_id: 'worker-1', p_processed_pages: 2, p_manifest: pages });
    await assert.rejects(rpc(db, 'finalize_chapter_import', { p_job_id: job.id, p_worker_id: 'worker-2', p_pages: pages }), { code: '55000' });
    const done = await rpc(db, 'finalize_chapter_import', { p_job_id: job.id, p_worker_id: 'worker-1', p_pages: pages });
    assert.equal(done.status, 'completed');
    assert.deepEqual((await db.query(`select c.titre, p.numero_page, p.statut from public.pages p join public.chapitres c on c.id = p.id_chapitre
      where c.id = $1 order by p.numero_page`, [done.chapter_id])).rows,
    [1, 2].map((number) => ({ titre: 'Romance Dawn', numero_page: number, statut: 'not_started' })));
  } finally { await db.close(); }
});
