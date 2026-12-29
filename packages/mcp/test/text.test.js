import assert from 'node:assert/strict';
import test from 'node:test';
import { lintText, nameWords, normalizeText } from '../src/annotation/text.js';

test('typographic characters are written like the validated chapters', () => {
  assert.equal(normalizeText(' C’est « Usopp le brave »…  '), 'C\'est "Usopp le brave"...');
});

test('correct bubbles raise no problem', () => {
  for (const text of ['!!', '?!', '...', 'Smack !', 'Ouaiiis !!', 'K.-O. !', '"Je préfère de loin la mort !"', 'Ou alors : ne pleure pas Nami...', 'Bille œuf stellaire !!', 'Ah... Je comprends.']) {
    assert.deepEqual(lintText(text, ['Nami']), [], text);
  }
});

test('departures from the conventions are reported', () => {
  for (const [text, expected] of [
    ['Ça va!', /space is missing before "!"/],
    ['Il a dit: oui', /space is missing before ":"/],
    ['Attends..', /three dots/],
    ['QUOI ?!', /capitals/],
    ['Un oeuf', /ligature/],
    ['Smack ♡', /unusual character/],
    ['Les hommes d\'arlong !!', /may be the name Arlong/],
    ['Non ! pas ça', /lower-case letter follows/],
  ]) assert.match(lintText(text, ['Arlong']).join('\n'), expected, text);
});

test('names that are also common words are ignored', () => {
  assert.deepEqual(nameWords(['Monkey D. Luffy', 'Carotte', 'Mr. 5', 'Arlong']), ['Luffy', 'Arlong']);
});
