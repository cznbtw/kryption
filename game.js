// game.js — pure game logic, no database and no HTTP here.
// answer lookup, answer checking (ok / retry / timeout), daily question pick, rarity and tiers.

const questions = require('./data/questions.json');
const { normalize } = require('./normalize');
const { suggest } = require('./suggest');

const SECONDS_PER_QUESTION = 20;
const GRACE_SECONDS = 3;          // extra time for slow networks
const QUESTIONS_PER_DAY = 5;
const MAX_WRONG_ATTEMPTS = 30;  // after 30 different wrong tries the question is locked (anti brute force)
const GAME_TZ = process.env.GAME_TZ || 'Asia/Seoul';

// Tiers from rarest to most common. "maxPercent" is exclusive: Rare = 1% <= share < 4%.
const TIERS = [
  { name: 'Legendary', maxPercent: 1, points: 100 },
  { name: 'Rare', maxPercent: 4, points: 80 },
  { name: 'Uncommon', maxPercent: 10, points: 50 },
  { name: 'Familiar', maxPercent: 25, points: 30 },
  { name: 'Common', maxPercent: Infinity, points: 10 },
];

// ---------- Lookup of exact answers ----------

// For each question build a Map: normalized spelling -> answer object.
// Example for "editor": "vscode" -> {name:"VS Code"}, "visualstudiocode" -> {name:"VS Code"}, ...
const questionsById = new Map();
for (const question of questions) {
  const lookup = new Map();
  for (const answer of question.answers) {
    for (const spelling of [answer.name, ...(answer.aliases || [])]) {
      const key = normalize(spelling);
      if (lookup.has(key) && lookup.get(key) !== answer) {
        console.warn(`[questions.json] "${spelling}" is ambiguous in question "${question.id}"`);
      }
      lookup.set(key, answer);
    }
  }
  questionsById.set(question.id, { ...question, lookup });
}

function getQuestion(id) {
  return questionsById.get(id) || null;
}

// All question ids in file order, e.g. ['lang', 'browser', ...]
function allQuestionIds() {
  return questions.map((q) => q.id);
}

// Returns the matching answer object, or null if the answer is unknown.
function findAnswer(question, rawAnswer) {
  const key = normalize(rawAnswer);
  if (key === '') return null;
  return question.lookup.get(key) || null;
}

// ---------- Dates in the game time zone ----------

// Split a moment into year/month/day/hour/minute/second as seen in GAME_TZ.
function tzParts(date) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: GAME_TZ,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = {};
  for (const p of formatter.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return parts;
}

// Today's game date, e.g. "2026-12-12".
function todayString(now = new Date()) {
  const p = tzParts(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

// The moment of the next midnight in GAME_TZ, as an ISO string (UTC).
function nextRoundAt(now = new Date()) {
  const p = tzParts(now);
  // Offset of the time zone = local clock read as if it were UTC, minus real UTC.
  const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offsetMs = localAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  // Date.UTC handles day 32 -> next month automatically.
  const nextMidnightLocalAsUtc = Date.UTC(p.year, p.month - 1, p.day + 1);
  return new Date(nextMidnightLocalAsUtc - offsetMs).toISOString();
}

// ---------- Daily question pick (seeded shuffle) ----------

// Turn a string into a 32-bit number (FNV-1a hash). Same string -> same number.
function hashString(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

// Small pseudo-random generator ("mulberry32"). Same seed -> same sequence of numbers.
function seededRandom(seed) {
  let a = seed;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; // number in [0, 1)
  };
}

// All question ids in a shuffled order that depends only on the date (Fisher-Yates shuffle
// with the date as the seed). The first 5 ids are the day's set; the rest are used as
// replacements if a stored id disappears from questions.json.
function shuffledIdsForDate(dateString) {
  // The seed keeps the old product name on purpose: changing it would reshuffle every day's questions.
  const random = seededRandom(hashString('rare-answer:' + dateString));
  const list = allQuestionIds();
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// Today's 5 question ids, picked fresh (the server stores them in daily_sets, see server.js).
function pickDailyIds(dateString) {
  return shuffledIdsForDate(dateString).slice(0, QUESTIONS_PER_DAY);
}

// ---------- Rarity ----------

// votes: Map answerName -> real vote count.
// weight of an answer = seed + real votes; share = weight / sum of all weights * 100.
function shareOf(question, votes, answerName) {
  let total = 0;
  let mine = 0;
  for (const answer of question.answers) {
    const weight = answer.seed + (votes.get(answer.name) || 0);
    total += weight;
    if (answer.name === answerName) mine = weight;
  }
  return (mine / total) * 100;
}

function tierFor(percent) {
  return TIERS.find((tier) => percent < tier.maxPercent);
}

// The most popular answers, e.g. [{name:"VS Code", percent:52.1}, ...]
function topAnswers(question, votes, limit = 5) {
  return question.answers
    .map((answer) => ({ name: answer.name, percent: shareOf(question, votes, answer.name) }))
    .sort((a, b) => b.percent - a.percent)
    .slice(0, limit)
    .map((item) => ({ name: item.name, percent: round2(item.percent) }));
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// Share, tier and points of a recognized answer, using the distribution BEFORE this answer.
function rate(question, votes, answerName) {
  const percent = shareOf(question, votes, answerName);
  const tier = tierFor(percent);
  return { percent: round2(percent), tier: tier.name, points: tier.points };
}

// ---------- Checking one answer (shared by the daily round and practice) ----------

// Seconds left on the clock of an open question (without the grace time), never below 0.
function secondsLeft(startedAt, now) {
  return Math.max(0, round2(SECONDS_PER_QUESTION - (now - startedAt) / 1000));
}

// open = the stored state of the open question: { startedAt, attempts, lastNormalized }
//   attempts       = how many different wrong answers were tried so far
//   lastNormalized = the previous wrong try (normalized), to detect "same text again"
// Returns what should happen; the caller (server.js) saves it to the right table:
//   { status: 'timeout' }                                  time over or empty answer -> 0 points
//   { status: 'capped' }                                   too many wrong tries -> HTTP 429
//   { status: 'ok', answer }                               recognized answer object from questions.json
//   { status: 'retry', suggestion, repeat, normalized }    not recognized, question stays open
function checkAnswer(question, open, rawAnswer, now) {
  const limitMs = (SECONDS_PER_QUESTION + GRACE_SECONDS) * 1000;
  // Time is checked first: even a correct answer is worth 0 after the limit.
  if (rawAnswer.trim() === '' || now - open.startedAt > limitMs) {
    return { status: 'timeout' };
  }
  // After the cap every answer is refused until the time runs out, otherwise
  // a script could keep guessing and learn the answer list from the "ok" replies.
  if (open.attempts >= MAX_WRONG_ATTEMPTS) {
    return { status: 'capped' };
  }
  const answer = findAnswer(question, rawAnswer);
  if (answer) {
    return { status: 'ok', answer };
  }
  const normalized = normalize(rawAnswer);
  return {
    status: 'retry',
    suggestion: suggest(question, rawAnswer), // at most ONE hint, or null
    repeat: normalized === open.lastNormalized, // same text as the previous try
    normalized,
  };
}

module.exports = {
  SECONDS_PER_QUESTION,
  GRACE_SECONDS,
  QUESTIONS_PER_DAY,
  MAX_WRONG_ATTEMPTS,
  GAME_TZ,
  TIERS,
  normalize,
  getQuestion,
  allQuestionIds,
  findAnswer,
  checkAnswer,
  secondsLeft,
  todayString,
  nextRoundAt,
  shuffledIdsForDate,
  pickDailyIds,
  shareOf,
  tierFor,
  rate,
  topAnswers,
  round2,
};
