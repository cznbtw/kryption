// Tests for "did you mean" (suggest.js). Run with: npm test
const test = require('node:test');
const assert = require('node:assert');
const { suggest, editDistance } = require('../suggest');
const game = require('../game');

const git = game.getQuestion('git');
const lang = game.getQuestion('lang');
const devsite = game.getQuestion('devsite');

test('typo in a two-word alias: "git pusj" -> "git push"', () => {
  assert.strictEqual(suggest(git, 'git pusj'), 'git push');
});

test('missing letter: "pyton" -> "Python"', () => {
  assert.strictEqual(suggest(lang, 'pyton'), 'Python');
});

test('missing letter in a long word: "javscript" -> "JavaScript"', () => {
  assert.strictEqual(suggest(lang, 'javscript'), 'JavaScript');
});

test('adjacent swap counts as one typo: "pyhton" -> "Python"', () => {
  assert.strictEqual(editDistance('pyhton', 'python'), 1);
  assert.strictEqual(suggest(lang, 'pyhton'), 'Python');
});

test('the written form that matched is returned: "stak overflow" -> "Stack Overflow"', () => {
  assert.strictEqual(suggest(devsite, 'stak overflow'), 'Stack Overflow');
});

test('garbage gives no suggestion: "xyzzy" -> null', () => {
  assert.strictEqual(suggest(lang, 'xyzzy'), null);
});

test('input shorter than 3 characters: "ab" -> null', () => {
  assert.strictEqual(suggest(lang, 'ab'), null);
});

// An exact match is found BEFORE suggest() is asked (order: exact -> suggest -> not found),
// so the player never sees a hint for a correct answer. Note: suggest() itself would return
// a neighbour (suggest(lang, 'Python') gives 'python3', 1 typo away), which is why the order matters.
test('exact match gives no suggestion: "Python" -> ok, no hint', () => {
  const open = { startedAt: 0, attempts: 0, lastNormalized: null };
  for (const [question, typed] of [[lang, 'Python'], [git, 'git push']]) {
    const result = game.checkAnswer(question, open, typed, 1000);
    assert.strictEqual(result.status, 'ok');
    assert.strictEqual(result.suggestion, undefined);
  }
});

test('short words allow only one typo: "pzsj" (2 typos from "push") -> null', () => {
  assert.strictEqual(suggest(git, 'pzsj'), null);
});
