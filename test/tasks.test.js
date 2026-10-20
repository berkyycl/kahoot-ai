import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TASKS } from '../src/tasks.js';

const req = { question: 'Q?', choices: ['a', 'b', 'c', 'd'] };

test('single choice: the option letter, or else the option it names', () => {
  assert.equal(TASKS.choice.parse('C', req), 2);
  assert.equal(TASKS.choice.parse('**b**', req), 1);
  assert.equal(TASKS.choice.parse('D) d', req), 3);
  assert.equal(TASKS.choice.parse('F', req), null); // there are only four options
  assert.equal(TASKS.choice.parse('no idea', req), null);
  const years = { question: 'When did World War I end?', choices: ['1914', '1918', '1939', '1945'] };
  assert.equal(TASKS.choice.parse('B', years), 1);
  assert.equal(TASKS.choice.parse('1918', years), 1); // the option itself instead of its letter
  const countries = { question: '?', choices: ['Austria', 'Bélgica', 'Chile'] };
  assert.equal(TASKS.choice.parse('Bélgica', countries), 1); // not read as the letter B
});

test('single choice: sentences in other languages and scripts', () => {
  assert.equal(TASKS.choice.parse('A resposta correta é a C', req), 2); // that first A is an article
  assert.equal(TASKS.choice.parse('C. A and B are wrong', req), 2);
  assert.equal(TASKS.choice.parse('答案是C', req), 2);
  assert.equal(TASKS.choice.parse('정답은 C입니다', req), 2);
  assert.equal(TASKS.choice.parse('Ｃ', req), 2); // full-width
  assert.equal(TASKS.choice.parse('E la risposta è C', req), 2); // E isn't one of the four options
  const vitamins = { question: '?', choices: ['Vitamin D', 'Vitamin C', 'Vitamin A', 'Vitamin E'] };
  assert.equal(TASKS.choice.parse('Vitamin C', vitamins), 1); // an option's text, not the letter C
});

test('search replies: the last FINAL line counts, not the letters in the snippets', () => {
  assert.equal(TASKS.choiceSearch.parse('Sources A, D and C say…\nFINAL: B', req), 1);
  assert.equal(TASKS.choiceSearch.parse('FINAL ANSWER: D', req), 3);
  assert.equal(TASKS.research.parse('…Finally, the city is Paris.\n**FINAL:** “Paris”. 【2†L1】', req), 'Paris');
  assert.equal(TASKS.research.parse('Just the answer\nParis', req), 'Paris');
});

test('multi-select: every listed option letter, once', () => {
  assert.deepEqual(TASKS.multi.parse('A, C, C', req), [0, 2]);
  assert.deepEqual(TASKS.multi.parse('B and D', req), [1, 3]);
  assert.deepEqual(TASKS.multi.parse('b, d', req), [1, 3]);
  assert.deepEqual(TASKS.multi.parse('A와 C', req), [0, 2]);
  assert.deepEqual(TASKS.multi.parse('A) Vitamin C, B) Vitamin D', req), [0, 1]); // letters in the texts don't count
  assert.equal(TASKS.multi.parse('none', req), null);
});

test('type answer: at most 20 characters', () => {
  assert.equal(TASKS.text.parse('"Photosynthesis in plants."', req), 'Photosynthesis in pl');
});

test('screenshots: the tile color', () => {
  assert.equal(TASKS.vision.parse('Yellow.', req), 'yellow');
  assert.equal(TASKS.vision.parse('none', req), 'none');
  assert.equal(TASKS.vision.parse('maybe', req), null);
});

test('the options and the hint go into the prompt', () => {
  const prompt = TASKS.choice.prompt({ ...req, choices: ['Paris', ''], note: 'Paris', fromWeb: true });
  assert.equal(prompt, 'Q?\n\nA) Paris\nB) (image)\n\nWeb research found this answer: Paris');
});
