const assert = require('node:assert/strict');
const test = require('node:test');
const { IDS, as, createDatabase, seedAccounts } = require('./helpers/database');

// Unit vector whose cosine similarity with the query [1, 0, 0...] is `similarity`.
function embedding(dimensions, similarity) {
  const values = new Array(dimensions).fill(0);
  values[0] = similarity;
  values[1] = Math.sqrt(1 - similarity ** 2);
  return JSON.stringify(values);
}

const description = (arc, ...characters) => JSON.stringify({ content: 'page', metadata: { arc, characters } });

test('semantic search filters before it limits, for the three engines', async () => {
  const db = await createDatabase();
  try {
    await db.exec(`
      insert into public.mangas(slug, titre, enabled) values ('one-piece', 'One Piece', true), ('hidden', 'Masquée', false);
      insert into public.tomes(numero, manga_id) values (1, 1), (2, 1), (1, 2);
      insert into public.chapitres(id_tome, numero) values (1, 1), (2, 2), (3, 1);`);
    const add = (chapter, number, similarity, text) => db.query(`insert into public.pages
      (id_chapitre, numero_page, url_image, description, embedding_voyage, embedding_gemini, embedding_f2llm)
      values ($1, $2, 'r2://page', $3, $4, $5, $6)`,
    [chapter, number, text, embedding(1024, similarity), embedding(3072, similarity), embedding(640, similarity)]);
    // Volume 1 fills the global top; volume 2 only comes after 60 better pages.
    for (let index = 0; index < 60; index += 1) await add(1, index, 0.99 - index * 0.001, description('East Blue', 'Zoro'));
    await add(2, 1, 0.6, description('Alabasta', 'Monkey D. Luffy'));
    await add(2, 2, 0.5, description('Alabasta', '100%_Nami'));
    await add(2, 3, 0.2, description('Alabasta', 'Monkey D. Luffy'));
    await add(3, 1, 0.999, description('East Blue', 'Kaguya'));

    const old = await as(db, 'service_role', null, 'select tome_numero from public.match_pages($1, 0.3, 50)', [embedding(1024, 1)]);
    assert.equal(old.filter((row) => row.tome_numero === 2).length, 0, 'the former RPC misses volume 2');

    for (const [name, dimensions] of [['match_pages_filtered', 1024], ['match_pages_gemini_filtered', 3072], ['match_pages_f2llm_filtered', 640]]) {
      const search = (filters = {}) => {
        const args = { query_embedding: embedding(dimensions, 1), match_threshold: 0.3, match_count: 50, ...filters };
        return as(db, 'service_role', null, `select * from public.${name}(${Object.keys(args).map((key, index) => `${key} => $${index + 1}`).join(', ')})`, Object.values(args));
      };
      const chapters = async (filters) => (await search(filters)).map((row) => `${row.manga_slug}/${row.tome_numero}/${row.numero_page}`);

      const volume = await search({ p_manga_slug: 'one-piece', p_tome_numero: 2 });
      assert.deepEqual(volume.map((row) => row.numero_page), [1, 2], name);
      assert.deepEqual(Object.keys(volume[0]), ['id', 'url_image', 'description', 'numero_page', 'chapitre_numero', 'tome_numero', 'id_tome', 'manga_slug', 'similarity']);
      assert.ok(Math.abs(volume[0].similarity - 0.6) < 0.001);
      assert.deepEqual(await chapters({ p_characters: ['luffy'] }), ['one-piece/2/1'], name);
      assert.deepEqual(await chapters({ p_characters: ['%_nami', 'absent'] }), ['one-piece/2/2'], 'wildcards are plain text');
      assert.deepEqual(await chapters({ p_characters: ['%'] }), ['one-piece/2/2']);
      assert.deepEqual(await chapters({ p_arc: 'alaba' }), ['one-piece/2/1', 'one-piece/2/2'], name);

      const top = await chapters({ match_count: 3 });
      assert.deepEqual(top, ['one-piece/1/0', 'one-piece/1/1', 'one-piece/1/2'], name);
      assert.equal((await chapters({ p_enabled_only: false, match_count: 1 }))[0], 'hidden/1/1');
      assert.deepEqual(await chapters({ p_manga_slug: 'hidden' }), []);
      assert.equal((await search({ match_count: 500, p_characters: [], p_arc: '' })).length, 62, 'empty filters are no filters');
      await assert.rejects(as(db, 'authenticated', IDS.user, `select * from public.${name}($1)`, [embedding(dimensions, 1)]), { code: '42501' });
    }
  } finally { await db.close(); }
});

test('OCR search ranks validated text, filters by series and metadata, and uses the trigram index', async () => {
  const db = await createDatabase();
  try {
    await seedAccounts(db);
    await db.exec(`
      insert into public.mangas(slug, titre) values ('one-piece', 'One Piece'), ('other', 'Other');
      insert into public.tomes(numero, manga_id) values (1, 1), (2, 1), (1, 2);
      insert into public.chapitres(id_tome, numero) values (1, 1), (2, 1), (3, 1);
      insert into public.pages(id_chapitre, numero_page, url_image, description) values
        (1, 1, 'a', '{"metadata":{"characters":["Luffy"],"arc":"East Blue"}}'),
        (1, 2, 'b', '{"metadata":{"characters":["Zoro"],"arc":"Alabasta"}}'),
        (2, 1, 'c', '{"metadata":{"characters":["Luffy"],"arc":"East Blue"}}'),
        (3, 1, 'd', '{"metadata":{"characters":["Luffy"],"arc":"East Blue"}}'),
        (1, 3, 'e', '{"metadata":{"characters":["Luffy"],"arc":"East Blue"}}'),
        (1, 4, 'f', '{"metadata":{"characters":["Nami"],"arc":"East Blue"}}');`);
    await db.query(`insert into public.bulles(id_page, id_user_createur, x, y, w, h, texte_propose, statut)
      select page, $1, 0, 0, 5, 5, text, statut::public.statut_bulle from (values
        (1, 'L’équipage protège le cœur de l’œuvre.', 'Validé'), (1, 'Équipage !', 'Validé'),
        (2, 'Un équipage rival approche.', 'Validé'), (3, 'L’équipage protège le cœur.', 'Validé'),
        (4, 'L’équipage protège le cœur.', 'Validé'), (5, 'Équipage fantôme.', 'Proposé'),
        (6, 'Le capitaine navigue sur la mer.', 'Validé')) as v(page, text, statut)`, [IDS.user]);
    const search = async (terms, { slug = 'one-piece', tome = 1, characters = null, arc = null, limit = 160 } = {}) => as(db, 'service_role', null,
      'select page_id, candidate_score from public.search_ocr_page_candidates($1, $2, $3, $4, $5, $6, 600)',
      [JSON.stringify(terms.map((term) => ({ term, weight: 1 }))), slug, tome, characters, arc, limit]);
    const pages = async (...args) => (await search(...args)).map((row) => row.page_id);

    assert.equal((await pages(['equipage', 'coeur']))[0], 1);
    assert.deepEqual(await pages(['coeu']), [], 'short terms never match approximately');
    assert.deepEqual(await pages(['mer']), [6], 'three-letter terms match whole words');
    assert.deepEqual(await pages(['capitainne'], { characters: ['nami'], arc: 'east' }), [6]);
    assert.deepEqual(await pages(['equipage'], { characters: ['Luffy'], arc: 'East Blue' }), [1]);
    assert.deepEqual(await pages(['equipage'], { slug: 'other', limit: 1 }), [4], 'the series filter applies before the limit');
    const scores = await search(['equipage']);
    assert.deepEqual(scores.map((row) => row.page_id).sort(), [1, 2], 'proposed text stays out');
    assert.ok(Math.abs(scores[0].candidate_score - scores[1].candidate_score) < 1e-6, 'repeated text does not raise the score');

    await db.query(`insert into public.bulles(id_page, id_user_createur, x, y, w, h, texte_propose, statut)
      select 1, $1, 0, 0, 5, 5, 'remplissage ' || md5(n::text), 'Validé' from generate_series(1, 14000) n`, [IDS.user]);
    await db.exec('analyze public.bulles');
    const { rows } = await db.query(`explain (costs off) select b.id_page
      from (values ('mer'), ('equipage'), ('capitaine')) t(term), lateral (
        select id_page from public.bulles b
        where b.statut = 'Validé' and b.texte_recherche <> '' and (
          (char_length(t.term) between 3 and 4 and b.texte_recherche like '%' || t.term || '%'
            and position(' ' || t.term || ' ' in ' ' || b.texte_recherche || ' ') > 0)
          or (char_length(t.term) between 5 and 7 and t.term operator(extensions.<<%) b.texte_recherche)
          or (char_length(t.term) >= 8 and t.term operator(extensions.<<%) b.texte_recherche))) b`);
    assert.match(rows.map((row) => row['QUERY PLAN']).join('\n'), /idx_bulles_validated_texte_recherche_trgm/);
  } finally { await db.close(); }
});
