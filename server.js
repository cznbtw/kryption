// server.js — Express app: API routes, input validation and scoring.

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const game = require('./game');
const { db, queries } = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const app = express();

// Nginx runs on the same machine, so trust the X-Forwarded-For header only from 127.0.0.1.
// Then req.ip is the real client IP (needed for the rate limit).
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');

// Parse JSON bodies; anything bigger than 2 KB is rejected with 413.
app.use(express.json({ limit: '2kb' }));

// ---------- Simple in-memory rate limit: 240 requests per minute per IP on /api ----------

const RATE_LIMIT = 240; // retries and practice need more requests than v1
const RATE_WINDOW_MS = 60 * 1000;
const hits = new Map(); // ip -> { count, windowStart }

app.use('/api', (req, res, next) => {
  const now = Date.now();
  let entry = hits.get(req.ip);
  if (!entry || now - entry.windowStart >= RATE_WINDOW_MS) {
    entry = { count: 0, windowStart: now }; // start a new 1-minute window
    hits.set(req.ip, entry);
  }
  entry.count++;
  if (entry.count > RATE_LIMIT) {
    return res.status(429).json({ error: 'Too many requests, slow down' });
  }
  next();
});

// Forget old entries once a minute so the Map does not grow forever.
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of hits) {
    if (now - entry.windowStart >= RATE_WINDOW_MS) hits.delete(ip);
  }
}, RATE_WINDOW_MS).unref();

// ---------- Validation helpers ----------

// Error that carries an HTTP status code; the error handler at the bottom turns it into JSON.
// Express 4 sends anything thrown inside a (synchronous) route handler to the error handler.
class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra; // optional additional fields for the JSON response
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// \p{L} = any letter of any alphabet (Latin, Korean Hangul, ...). The "u" flag enables it.
const NICKNAME_RE = /^[\p{L}0-9 _-]{1,16}$/u;
const MAX_ANSWER_LENGTH = 100;

function requirePlayer(playerId) {
  if (typeof playerId !== 'string' || !UUID_RE.test(playerId)) {
    throw new HttpError(400, 'playerId must be a UUID');
  }
  const player = queries.getPlayer.get(playerId);
  if (!player) throw new HttpError(404, 'Unknown player');
  return player;
}

// The 5 questions of a day. The ids are stored in daily_sets on the first request of the
// day, so adding questions to questions.json (and restarting) never changes a running day.
function dailySet(date) {
  let row = queries.getDailySet.get(date);
  if (!row) {
    queries.insertDailySet.run(date, JSON.stringify(game.pickDailyIds(date)));
    row = queries.getDailySet.get(date);
  }
  let ids = JSON.parse(row.question_ids);
  // A stored id may have been removed from questions.json. Replace it with the next unused
  // id of the same seeded order: deterministic, so every server would pick the same one.
  if (ids.some((id) => !game.getQuestion(id))) {
    const spare = game.shuffledIdsForDate(date).filter((id) => !ids.includes(id));
    ids = ids.map((id) => {
      if (game.getQuestion(id)) return id;
      const replacement = spare.shift();
      console.warn(`[daily] question "${id}" of ${date} no longer exists, replaced by "${replacement}"`);
      return replacement;
    });
    queries.updateDailySet.run(JSON.stringify(ids), date);
  }
  return ids.map((id) => game.getQuestion(id));
}

// Today's set as a JSON array string, for the "only today's set" SQL filters in db.js.
function dailyIdsJson(date) {
  return JSON.stringify(dailySet(date).map((q) => q.id));
}

// The question must exist AND be part of today's set.
function requireTodayQuestion(questionId, today) {
  if (typeof questionId !== 'string' || questionId.length > 50) {
    throw new HttpError(400, 'questionId must be a string');
  }
  const question = dailySet(today).find((q) => q.id === questionId);
  if (!question) throw new HttpError(404, 'Question is not in today\'s set');
  return question;
}

// Convert a "plays" row into the result object the client sees.
function toResult(play) {
  return {
    status: play.status,
    canonical: play.canonical,
    tier: play.tier,
    percent: play.percent,
    points: play.points,
  };
}

// Read the vote counts of one question into a Map: answerName -> count.
function readVotes(questionId) {
  const votes = new Map();
  for (const row of queries.getVotes.all(questionId)) votes.set(row.answer, row.count);
  return votes;
}

// The "answer" field of a request body: a string up to 100 characters (missing = empty).
function readAnswer(body) {
  let answer = body ? body.answer : undefined;
  if (answer === undefined || answer === null) answer = '';
  if (typeof answer !== 'string') throw new HttpError(400, 'answer must be a string');
  answer = answer.trim();
  if (answer.length > MAX_ANSWER_LENGTH) throw new HttpError(400, 'answer is too long');
  return answer;
}

// ---------- Answer handling shared by the daily round and practice ----------
//
// open  = the open question: { startedAt, attempts, lastNormalized }
// store = how this mode saves things (the only part that differs between the modes):
//   store.saveRetry(normalized)           remember one more wrong try
//   store.saveFinished(result, attempts)  save the final result (daily: + vote, practice: no vote)
// Runs inside one transaction: if anything throws, nothing is saved.
const handleAnswer = db.transaction((question, open, rawAnswer, now, store) => {
  const check = game.checkAnswer(question, open, rawAnswer, now);

  if (check.status === 'capped') {
    throw new HttpError(429, 'Too many wrong attempts on this question, wait for the timer');
  }

  if (check.status === 'retry') {
    // The same text as last time is not counted again.
    if (!check.repeat) store.saveRetry(check.normalized);
    return {
      result: { status: 'retry', suggestion: check.suggestion, repeat: check.repeat },
      attempts: check.repeat ? open.attempts : open.attempts + 1,
      secondsLeft: game.secondsLeft(open.startedAt, now),
    };
  }

  // Finished: 'ok' or 'timeout'. The distribution is read BEFORE any vote is added.
  const votes = readVotes(question.id);
  const top = game.topAnswers(question, votes, 5);
  let result;
  let attempts = open.attempts;
  if (check.status === 'ok') {
    result = { status: 'ok', canonical: check.answer.name, ...game.rate(question, votes, check.answer.name) };
    attempts += 1; // the correct answer is an attempt too
  } else {
    result = { status: 'timeout', canonical: null, tier: null, percent: null, points: 0 };
  }
  store.saveFinished(result, attempts);
  return { result, top };
});

// ---------- API ----------

// Create a player. The returned playerId is the player's "key": the browser keeps it.
app.post('/api/player', (req, res) => {
  const raw = req.body && req.body.nickname;
  if (typeof raw !== 'string') throw new HttpError(400, 'nickname is required');
  // NFC joins Korean letters typed in parts; collapse repeated spaces.
  const nickname = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!NICKNAME_RE.test(nickname)) {
    throw new HttpError(400, 'Nickname: 1-16 letters, digits, space, _ or -');
  }
  const playerId = crypto.randomUUID();
  queries.insertPlayer.run(playerId, nickname, Date.now());
  res.status(201).json({ playerId, nickname });
});

// Today's questions — only id, text and ko. The answer lists never leave the server.
app.get('/api/daily', (req, res) => {
  const today = game.todayString();
  res.json({
    date: today,
    secondsPerQuestion: game.SECONDS_PER_QUESTION,
    questions: dailySet(today).map((q) => ({ id: q.id, text: q.text, ko: q.ko, difficulty: q.difficulty })),
    nextRoundAt: game.nextRoundAt(),
  });
});

// The client shows a question -> the server remembers when. Calling it again keeps the first time.
app.post('/api/question/start', (req, res) => {
  const { playerId, questionId } = req.body || {};
  const today = game.todayString();
  requirePlayer(playerId);
  requireTodayQuestion(questionId, today);

  queries.startPlay.run(playerId, today, questionId, Date.now()); // ignored if it already exists
  const play = queries.getPlay.get(playerId, today, questionId);
  if (play.answered_at !== null) {
    throw new HttpError(409, 'Already answered', { result: toResult(play) });
  }
  res.json({
    startedAt: new Date(play.started_at).toISOString(),
    secondsLeft: game.secondsLeft(play.started_at, Date.now()),
    attempts: play.attempts, // wrong tries so far (after a reload the client shows the counter)
  });
});

// Daily answer: ok / retry / timeout, saved in "plays".
app.post('/api/answer', (req, res) => {
  const { playerId, questionId } = req.body || {};
  const today = game.todayString();
  requirePlayer(playerId);
  const question = requireTodayQuestion(questionId, today);
  const answer = readAnswer(req.body);
  const idsJson = dailyIdsJson(today);

  const play = queries.getPlay.get(playerId, today, questionId);
  if (!play) throw new HttpError(400, 'Question not started: call /api/question/start first');

  if (play.answered_at !== null) {
    // Already finished: return what was saved the first time.
    throw new HttpError(409, 'Already answered', {
      result: toResult(play),
      top: game.topAnswers(question, readVotes(questionId), 5),
      total: queries.totalOfDay.get(playerId, today, idsJson).total,
    });
  }

  const now = Date.now();
  const open = { startedAt: play.started_at, attempts: play.attempts, lastNormalized: play.last_normalized };
  const key = [playerId, today, questionId]; // primary key of the plays row
  const data = handleAnswer(question, open, answer, now, {
    saveRetry: (normalized) => queries.retryPlay.run(normalized, ...key),
    saveFinished: (result, attempts) => {
      // +1 vote only for a recognized answer (its share was already calculated without it)
      if (result.status === 'ok') queries.addVote.run(questionId, result.canonical);
      const info = queries.answerPlay.run(
        now, answer, result.canonical, result.status, result.tier, result.percent, result.points,
        attempts, ...key
      );
      // 0 changed rows = finished in between by another request -> roll everything back
      if (info.changes === 0) throw new HttpError(409, 'Already answered');
    },
  });

  if (data.result.status !== 'retry') data.total = queries.totalOfDay.get(playerId, today, idsJson).total;
  res.json(data);
});

// ---------- Practice: unlimited, random questions, no votes, no leaderboard ----------

// Give the player ONE random question and start its timer on the server.
// "exclude" = ids already seen in this browser session, so questions do not repeat.
app.post('/api/practice/question', (req, res) => {
  const { playerId } = req.body || {};
  requirePlayer(playerId);
  const exclude = (req.body && req.body.exclude) || [];
  if (!Array.isArray(exclude) || exclude.length > 100 || !exclude.every((id) => typeof id === 'string')) {
    throw new HttpError(400, 'exclude must be an array of question ids');
  }

  const all = game.allQuestionIds();
  let candidates = all.filter((id) => !exclude.includes(id));
  if (candidates.length === 0) candidates = all; // everything seen: start over with the whole pool
  // crypto.randomInt = cryptographically strong random number in [0, length)
  const question = game.getQuestion(candidates[crypto.randomInt(candidates.length)]);

  queries.startPractice.run(playerId, question.id, Date.now()); // replaces an older open question
  res.json({
    id: question.id,
    text: question.text,
    ko: question.ko,
    difficulty: question.difficulty,
    secondsPerQuestion: game.SECONDS_PER_QUESTION,
  });
});

// Practice answer: same rules as /api/answer, but the result goes to practice_plays
// and NO vote is added (so practice cannot change the rarity of answers).
app.post('/api/practice/answer', (req, res) => {
  const { playerId, questionId } = req.body || {};
  requirePlayer(playerId);
  if (typeof questionId !== 'string' || questionId.length > 50) {
    throw new HttpError(400, 'questionId must be a string');
  }
  const answer = readAnswer(req.body);

  const active = queries.getPracticeActive.get(playerId);
  if (!active || active.question_id !== questionId) {
    throw new HttpError(404, 'No open practice question with this id');
  }
  const question = game.getQuestion(questionId);
  if (!question) throw new HttpError(404, 'Question no longer exists');

  const now = Date.now();
  const open = { startedAt: active.started_at, attempts: active.attempts, lastNormalized: active.last_normalized };
  const data = handleAnswer(question, open, answer, now, {
    saveRetry: (normalized) => queries.retryPractice.run(normalized, playerId, questionId),
    saveFinished: (result, attempts) => {
      // Close the open question first; 0 rows = already finished by another request.
      if (queries.finishPractice.run(playerId, questionId).changes === 0) {
        throw new HttpError(409, 'Already answered');
      }
      queries.insertPracticePlay.run(
        playerId, questionId, result.status, result.canonical, result.tier, result.percent,
        result.points, attempts, now
      );
    },
  });
  res.json(data);
});

// Today's progress of one player, so the game can continue after a page reload.
app.get('/api/progress', (req, res) => {
  const playerId = req.query.playerId;
  const player = requirePlayer(playerId);
  const today = game.todayString();
  const idsJson = dailyIdsJson(today);
  const rows = queries.playsOfDay.all(playerId, today, idsJson);
  res.json({
    date: today,
    nickname: player.nickname,
    total: queries.totalOfDay.get(playerId, today, idsJson).total,
    plays: rows.map((row) => ({
      questionId: row.question_id,
      answered: row.answered_at !== null,
      answer: row.raw_answer,
      attempts: row.attempts,
      ...toResult(row),
    })),
  });
});

// Top 10 of today. Player ids are secret, so the list only says whether a row is "you".
app.get('/api/leaderboard', (req, res) => {
  const me = typeof req.query.playerId === 'string' ? req.query.playerId : null;
  const today = game.todayString();
  const rows = queries.leaderboard.all(today, dailyIdsJson(today), 10);
  res.json(rows.map((row) => ({
    nickname: row.nickname,
    total: row.total,
    isMe: row.player_id === me,
  })));
});

app.get('/api/stats', (req, res) => {
  const today = game.todayString();
  res.json({
    date: today,
    ...queries.stats.get(today, dailyIdsJson(today)), // players, answers (finished plays only)
    totalQuestions: game.allQuestionIds().length,       // size of the question pool
  });
});

// Unknown /api/... route -> JSON 404 (not the HTML page).
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// Static front end: public/index.html, style.css, app.js.
app.use(express.static(path.join(__dirname, 'public')));

// Error handler: every error becomes {error: "..."} with a proper status code.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, ...err.extra });
  }
  // Errors from express.json(): broken JSON (400) or body too large (413).
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`Kryption listening on http://localhost:${PORT} (game time zone ${game.GAME_TZ})`);
});
