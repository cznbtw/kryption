// game.js — pure game logic, no database and no HTTP here.
// answer normalization, daily question pick, rarity (share) and tiers.

const questions = require('./data/questions.json');

const SECONDS_PER_QUESTION = 20;
const GRACE_SECONDS = 3;          // extra time for slow networks
const QUESTIONS_PER_DAY = 5;
const GAME_TZ = process.env.GAME_TZ || 'Asia/Seoul';

// Tiers from rarest to most common. "maxPercent" is exclusive: Rare = 1% <= share < 4%.
const TIERS = [
  { name: 'Legendary', maxPercent: 1, points: 100 },
  { name: 'Rare', maxPercent: 4, points: 80 },
  { name: 'Uncommon', maxPercent: 10, points: 50 },
  { name: 'Familiar', maxPercent: 25, points: 30 },
  { name: 'Common', maxPercent: Infinity, points: 10 },
];

// ---------- Normalization ----------

// "VS-Code", "vs code", "VSCode" -> "vscode";  "<div>" -> "div";  ".py" -> "py";  "C++" -> "c++"
// NFKC turns full-width characters (e.g. "ＶＳ") into normal ones.
function normalize(text) {
  return String(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9+#]/g, '');
}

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

// Pick today's 5 questions: Fisher-Yates shuffle with the date as the seed.
function dailyQuestions(dateString) {
  const random = seededRandom(hashString('rare-answer:' + dateString));
  const list = questions.map((q) => q.id);
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list.slice(0, QUESTIONS_PER_DAY).map((id) => questionsById.get(id));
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

module.exports = {
  SECONDS_PER_QUESTION,
  GRACE_SECONDS,
  QUESTIONS_PER_DAY,
  GAME_TZ,
  TIERS,
  normalize,
  getQuestion,
  findAnswer,
  todayString,
  nextRoundAt,
  dailyQuestions,
  shareOf,
  tierFor,
  topAnswers,
  round2,
};
