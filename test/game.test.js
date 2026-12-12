// Tests for normalization, exact match and the shared answer check (game.js). Run with: npm test
const test = require('node:test');
const assert = require('node:assert');
const game = require('../game');

const editor = game.getQuestion('editor');
const git = game.getQuestion('git');

test('"VS-Code", "vs code" and "vscode" all match "VS Code"', () => {
  for (const typed of ['VS-Code', 'vs code', 'vscode', 'ＶＳ Code']) {
    assert.strictEqual(game.findAnswer(editor, typed).name, 'VS Code', typed);
  }
});

test('normalization keeps + and # and Korean letters', () => {
  assert.strictEqual(game.normalize('C++'), 'c++');
  assert.strictEqual(game.normalize('C#'), 'c#');
  assert.strictEqual(game.normalize('<div>'), 'div');
  assert.strictEqual(game.normalize('카 톡!'), '카톡');
  assert.strictEqual(game.findAnswer(game.getQuestion('social'), '카톡').name, 'KakaoTalk');
});

test('unknown answer -> null', () => {
  assert.strictEqual(game.findAnswer(editor, 'microsoft word'), null);
});

// checkAnswer: open question started at t=0
const open = { startedAt: 0, attempts: 0, lastNormalized: null };

test('checkAnswer: recognized answer -> ok', () => {
  const r = game.checkAnswer(git, open, 'git push', 5000);
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.answer.name, 'push');
});

test('checkAnswer: typo -> retry with one suggestion', () => {
  const r = game.checkAnswer(git, open, 'git pusj', 5000);
  assert.deepStrictEqual(r, { status: 'retry', suggestion: 'git push', repeat: false, normalized: 'gitpusj' });
});

test('checkAnswer: same text as the previous try -> repeat', () => {
  const r = game.checkAnswer(git, { ...open, attempts: 1, lastNormalized: 'asdfgh' }, 'ASDFGH', 5000);
  assert.strictEqual(r.status, 'retry');
  assert.strictEqual(r.repeat, true);
  assert.strictEqual(r.suggestion, null);
});

test('checkAnswer: correct answer after 20 + 3 s -> timeout', () => {
  assert.strictEqual(game.checkAnswer(git, open, 'push', 23001).status, 'timeout');
  assert.strictEqual(game.checkAnswer(git, open, 'push', 23000).status, 'ok');
});

test('checkAnswer: empty answer -> timeout', () => {
  assert.strictEqual(game.checkAnswer(git, open, '   ', 1000).status, 'timeout');
});

test('checkAnswer: after 30 wrong tries every answer is capped', () => {
  const tired = { ...open, attempts: game.MAX_WRONG_ATTEMPTS };
  assert.strictEqual(game.checkAnswer(git, tired, 'nothing', 1000).status, 'capped');
  assert.strictEqual(game.checkAnswer(git, tired, 'push', 1000).status, 'capped');
});

test('daily pick: same date -> same 5 ids', () => {
  assert.deepStrictEqual(game.pickDailyIds('2026-12-12'), game.pickDailyIds('2026-12-12'));
  assert.strictEqual(new Set(game.pickDailyIds('2026-12-12')).size, 5);
});

// ---------- Update 5: seeds from list order, Legendary limit, difficulty mix ----------

test('every question has a difficulty and seeds that add up to 100', () => {
  for (const id of game.allQuestionIds()) {
    const q = game.getQuestion(id);
    assert.ok(game.DIFFICULTIES.includes(q.difficulty), id);
    const sum = q.answers.reduce((s, a) => s + a.seed, 0);
    assert.ok(Math.abs(sum - 100) < 0.5, `${id}: ${sum}`);
  }
});

test('seeds fall along the list: earlier answers are more popular', () => {
  const q = game.getQuestion('browser');
  for (let i = 1; i < q.answers.length; i++) assert.ok(q.answers[i - 1].seed >= q.answers[i].seed);
});

test('without votes at most 3 answers per question are Legendary, the others below 0.5% are Rare', () => {
  for (const id of game.allQuestionIds()) {
    const q = game.getQuestion(id);
    const tiers = q.answers.map((a) => game.rate(q, new Map(), a.name).tier);
    const legendary = tiers.filter((t) => t === 'Legendary').length;
    assert.ok(legendary >= 1 && legendary <= game.LEGENDARY_LIMIT, `${id}: ${legendary}`);
    assert.ok(tiers.filter((t) => t === 'Rare').length > legendary, `${id}: more Rare than Legendary`);
  }
});

test('a deep cut that many players give stops being Legendary', () => {
  const q = game.getQuestion('browser');
  const last = q.answers[q.answers.length - 1].name;
  assert.strictEqual(game.rate(q, new Map(), last).tier, 'Legendary');
  assert.notStrictEqual(game.rate(q, new Map([[last, 5]]), last).tier, 'Legendary');
});

test('daily set: 2 easy, 2 medium, 1 hard, easy first', () => {
  for (const date of ['2026-12-12', '2026-12-13', '2027-01-01', '2027-06-30']) {
    const levels = game.pickDailyIds(date).map((id) => game.getQuestion(id).difficulty);
    assert.deepStrictEqual(levels, ['easy', 'easy', 'medium', 'medium', 'hard'], date);
  }
});
