import assert from 'node:assert/strict';
import test from 'node:test';
import { createFakeSite } from './helpers/fakeSite.js';
import { startAdmin } from './helpers/servers.js';

const PAGE = { chapter: 5, page: 1 };
const box = (x, y, w = 80, h = 40) => ({ x, y, w, h });
const detected = (x, y, indra, falcon = indra) => ({ kind: 'bubble', source: 'detector', score: 0.9, box: box(x, y), indra, falcon });
const DRAFT = [
  detected(300, 20, 'Luffy !'),
  detected(200, 20, 'Klot', 'Klat'),
  detected(20, 400, 'Grillage'),
  { kind: 'possible', source: 'dark bubble', score: null, box: box(20, 200), indra: 'Gra', falcon: 'Grab' },
];
const texts = (site) => site.page(101).map((bubble) => bubble.texte_propose);

test('a page is saved in one call, in the given order', async (t) => {
  const site = createFakeSite();
  const { call } = await startAdmin(t, site, DRAFT);
  await call('run_ocr', { chapter: 5 });

  const saved = await call('save_page', {
    ...PAGE,
    bubbles: [{ ref: 'd1' }, { text: 'Oui…', box: [-5, 100, 60, 30] }, { ref: 'd2', text: 'Klat' }, { ref: 'p1', text: 'Grab !!' }],
    discard: ['d3'],
  });

  assert.equal(saved.isError, false, saved.text);
  assert.equal(saved.images.length, 1);
  assert.deepEqual(texts(site), ['Luffy !', 'Oui...', 'Klat', 'Grab !!']);
  assert.deepEqual(site.page(101).map(({ order }) => order), [1, 2, 3, 4]);
  const { x, w } = site.page(101)[1];
  assert.deepEqual({ x, w }, { x: 0, w: 55 }, 'a frame is cut at the edge of the page');
  assert.match(saved.text, /nothing to report/);
});

test('a page that was only read shows its bubbles, not the problems of an empty page', async (t) => {
  const site = createFakeSite();
  const { call } = await startAdmin(t, site, DRAFT);
  await call('run_ocr', { chapter: 5 });

  const opened = await call('open_page', PAGE);
  assert.match(opened.text, /d2 .*Klot.*Klat/);
  assert.doesNotMatch(opened.text, /no bubble is saved/);

  const checked = await call('check_pages', { chapter: 5, pages: [1] });
  assert.match(checked.text, /no bubble is saved/);
});

test('a save can answer without the image', async (t) => {
  const site = createFakeSite();
  const { call } = await startAdmin(t, site, DRAFT);
  await call('run_ocr', { chapter: 5 });

  const saved = await call('save_page', { ...PAGE, bubbles: [{ ref: 'd1' }, { ref: 'd2', text: 'Klat' }], discard: ['d3'], image: false });
  assert.equal(saved.isError, false, saved.text);
  assert.equal(saved.images.length, 0);
  assert.deepEqual(texts(site), ['Luffy !', 'Klat']);
});

test('nothing is written while a bubble is forgotten or a disagreement is not settled', async (t) => {
  const site = createFakeSite({ bubbles: [{ ...box(100, 500), texte_propose: 'Déjà là' }] });
  const { call } = await startAdmin(t, site, DRAFT);
  await call('run_ocr', { chapter: 5 });

  const undecided = await call('save_page', { ...PAGE, bubbles: [{ ref: 'd1' }, { ref: 'd2' }] });
  assert.equal(undecided.isError, true);
  assert.match(undecided.text, /d2 needs a "text": Indra reads "Klot", Falcon reads "Klat"/);

  const forgotten = await call('save_page', { ...PAGE, bubbles: [{ ref: 'd1' }, { ref: 'd2', text: 'Klat' }] });
  assert.equal(forgotten.isError, true);
  assert.match(forgotten.text, /#1 "Déjà là", d3 "Grillage"/);
  assert.deepEqual(site.writes(), []);
});

test('saving the same page twice changes nothing the second time', async (t) => {
  const site = createFakeSite();
  const { call } = await startAdmin(t, site, DRAFT);
  await call('run_ocr', { chapter: 5 });
  const request = { ...PAGE, bubbles: [{ ref: 'd1' }, { ref: 'd2', text: 'Klat' }], discard: ['d3'] };
  await call('save_page', request);
  const writes = site.writes().length;

  const again = await call('save_page', request);
  assert.equal(again.isError, false, again.text);
  assert.equal(site.writes().length, writes);
  assert.deepEqual(texts(site), ['Luffy !', 'Klat']);
});

test('an interrupted save is completed without duplicates', async (t) => {
  const site = createFakeSite();
  const { call } = await startAdmin(t, site, DRAFT);
  await call('run_ocr', { chapter: 5 });
  site.failOnce('PUT', /reorder/, () => site.json({ error: 'Panne' }, 500));
  const request = { ...PAGE, bubbles: [{ ref: 'd2', text: 'Klat' }, { ref: 'd1' }], discard: ['d3'] };
  site.state.bubbles.push({ id: 900, id_page: 101, ...box(300, 20), texte_propose: 'Luffy !', order: 1, statut: 'Proposé' });

  const broken = await call('save_page', request);
  assert.equal(broken.isError, true);
  assert.match(broken.text, /only partly saved \(1 created, 0 updated, 0 deleted\): Panne/);

  const repaired = await call('save_page', request);
  assert.equal(repaired.isError, false, repaired.text);
  assert.deepEqual(texts(site), ['Klat', 'Luffy !']);
});

test('edit_bubbles changes only what it names', async (t) => {
  const site = createFakeSite({ bubbles: ['Un', 'Deux', 'Trois'].map((text, index) => ({ ...box(20, 100 * index + 20), texte_propose: text })) });
  const { call } = await startAdmin(t, site);

  const edited = await call('edit_bubbles', {
    ...PAGE,
    update: [{ ref: '#2', text: 'Deux !' }],
    remove: ['#1'],
    add: [{ text: 'Zéro', box: [200, 20, 50, 30], after: 'start' }],
  });
  assert.equal(edited.isError, false, edited.text);
  assert.deepEqual(texts(site), ['Zéro', 'Deux !', 'Trois']);

  await call('edit_bubbles', { ...PAGE, order: ['#3', '#1', '#2'] });
  assert.deepEqual(texts(site), ['Trois', 'Zéro', 'Deux !']);

  const twice = await call('edit_bubbles', { ...PAGE, add: [{ text: 'Zéro', box: [200, 20, 50, 30] }] });
  assert.match(twice.text, /already saved/);
  const incomplete = await call('edit_bubbles', { ...PAGE, order: ['#1'] });
  assert.match(incomplete.text, /2 missing/);
  assert.equal(site.page(101).length, 3);
});

test('a page is only submitted once it is reviewed and clean', async (t) => {
  const site = createFakeSite();
  const { call } = await startAdmin(t, site, DRAFT);
  await call('run_ocr', { chapter: 5 });
  await call('save_page', { ...PAGE, bubbles: [{ ref: 'd1', text: 'luffy !' }, { ref: 'd2', text: 'Klat' }], discard: ['d3'] });
  await call('save_page', { chapter: 5, page: 2, bubbles: [], discard: ['d1', 'd2', 'd3'] });

  const refused = await call('submit_pages', { chapter: 5 });
  assert.match(refused.text, /1 page\(s\) sent/);
  assert.match(refused.text, /page 1 not sent: warning: #1 "luffy !": the bubble starts with a lower-case letter/);
  assert.match(refused.text, /page 3 not sent: error: no bubble is saved/);
  assert.deepEqual(site.state.pages.map(({ statut }) => statut), ['not_started', 'pending_review', 'not_started']);

  await call('submit_pages', { chapter: 5, pages: [1], accept_warnings: true });
  assert.equal(site.state.pages[0].statut, 'pending_review');
  const again = await call('submit_pages', { chapter: 5, pages: [1] });
  assert.match(again.text, /already waits for validation/);
});

test('a page is sent back with a reason only', async (t) => {
  const site = createFakeSite();
  const { call } = await startAdmin(t, site);
  const request = { chapter: 5, pages: [1], decision: 'send_back' };
  assert.equal((await call('review_pages', request)).isError, true);
  assert.deepEqual(site.writes(), []);
  await call('review_pages', { ...request, comment: 'Bulle 3 coupée' });
  assert.equal(site.state.pages[0].commentaire_moderation, 'Bulle 3 coupée');
});

test('the report counts what each model read right', async (t) => {
  const site = createFakeSite();
  const { call } = await startAdmin(t, site, DRAFT);
  await call('run_ocr', { chapter: 5, pages: [1] });
  await call('save_page', { ...PAGE, bubbles: [{ ref: 'd1' }, { ref: 'd2', text: 'Klat' }, { ref: 'p1', text: 'Grab !!' }], discard: ['d3'] });
  const { text } = await call('chapter_report', { chapter: 5 });
  assert.match(text, /\| Indra OCR \| 1 \|\n\| Falcon OCR \| 2 \|/);
  assert.match(text, /non proposées par le détecteur : « Grab !! » \(p\. 1\)/);
  assert.match(text, /\| 1 \| Klot \| Klat \| Klat \|/);
  assert.match(text, /Pages sans lecture OCR : 2, 3/);
});
