import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exactChoice, matchChoice } from '../src/match.js';

test('ignores case, accents and punctuation', () => {
  assert.equal(matchChoice('São Paulo', ['Rio de Janeiro', 'Sao Paulo', 'Brasília']), 1);
  assert.equal(matchChoice('istanbul', ['İSTANBUL', 'Ankara']), 0);
  assert.equal(matchChoice('Łódź', ['Lodz', 'Kraków']), 0);
  assert.equal(matchChoice('Straße', ['strasse', 'weg']), 0);
});

test('true/false in many languages', () => {
  assert.equal(matchChoice('True', ['Verdadero', 'Falso']), 0);
  assert.equal(matchChoice('False', ['Vrai', 'Faux']), 1);
  assert.equal(matchChoice('True', ['Doğru', 'Yanlış']), 0);
  assert.equal(matchChoice('False', ['Prawda', 'Fałsz']), 1);
  assert.equal(matchChoice('True', ['正しい', '間違い']), 0);
  assert.equal(matchChoice('Yes', ['Нет', 'Да']), 1);
});

test('an answer that contains an option, or is contained in one, picks it', () => {
  assert.equal(matchChoice('Leonardo da Vinci', ['Michelangelo', 'da Vinci', 'Raphael']), 1);
  assert.equal(matchChoice('1945', ['1939', 'in 1945', '1918']), 1);
  assert.equal(matchChoice('8', ['18', '8', '80']), 1);
  assert.equal(matchChoice('東京', ['大阪', '東京都', '京都']), 1);
});

test('no confident, unique match gives null', () => {
  assert.equal(matchChoice('Paris', ['London', 'Berlin']), null);
  assert.equal(matchChoice('Water', ['Water vapor', 'Water droplet']), null);
  assert.equal(matchChoice('', ['a', 'b']), null);
  assert.equal(matchChoice(null, ['a', 'b']), null);
});

test('exact matches only', () => {
  assert.equal(exactChoice('paris', ['Paris', 'Paris, Texas']), 0);
  assert.equal(exactChoice('Paris', ['Paris Hilton', 'Paris, Texas']), null);
  assert.equal(exactChoice('True', ['Wahr', 'Falsch']), 0);
  assert.equal(exactChoice('Paris', ['Paris', 'paris']), null); // not unique
});
