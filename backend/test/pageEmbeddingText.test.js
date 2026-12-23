const assert = require('node:assert/strict');
const test = require('node:test');
const { buildPageEmbeddingText, normalizePageDescription, parseDescription } = require('../src/utils/pageEmbeddingText');

test('the embedding text is the same for an object and a legacy JSON string, in reading order', () => {
  const description = { content: 'Luffy  court.', metadata: { arc: 'Wano', characters: ['Luffy', 'Zoro'] } };
  const bulles = [
    { texte_propose: 'Sans ordre', statut: 'Validé', order: null },
    { texte_propose: 'Second', statut: 'Validé', order: 2 },
    { texte_propose: 'Refusé', statut: 'Rejeté', order: 3 },
    { texte_propose: 'Premier', statut: 'Validé', order: 1 },
  ];
  const expected = 'Luffy court. Arc: Wano Personnages: Luffy, Zoro Dialogues: Premier Second Sans ordre';
  assert.equal(buildPageEmbeddingText({ description, bulles }), expected);
  assert.equal(buildPageEmbeddingText({ description: JSON.stringify(description), bulles }), expected);
  assert.equal(buildPageEmbeddingText({ description: null, bulles: [] }), '');
});

test('unusual stored descriptions never throw and a broken JSON is logged without its content', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepEqual(parseDescription(null), {});
  assert.deepEqual(parseDescription('null'), { content: 'null' });
  assert.deepEqual(parseDescription('Texte simple'), { content: 'Texte simple' });
  assert.equal(warn.mock.callCount(), 0);
  assert.deepEqual(parseDescription('{"content": "secret'), { content: '{"content": "secret' });
  assert.equal(warn.mock.callCount(), 1);
  assert.doesNotMatch(warn.mock.calls[0].arguments[0], /secret/);
});

test('a received description becomes a complete object or is refused', () => {
  const expected = { content: 'Luffy', metadata: { arc: '', characters: [] } };
  assert.deepEqual(normalizePageDescription({ content: ' Luffy ', metadata: {} }), expected);
  assert.deepEqual(normalizePageDescription('{"content":"Luffy","other":1}'), expected);
  for (const invalid of ['{broken', [], { content: '' }, { content: 'x', metadata: { characters: 'Luffy' } }]) {
    assert.throws(() => normalizePageDescription(invalid), /Description invalide/);
  }
});
