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

// ---------- Simple in-memory rate limit: 120 requests per minute per IP on /api ----------

const RATE_LIMIT = 120;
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
    questions: dailySet(today).map((q) => ({ id: q.id, text: q.text, ko: q.ko })),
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
  const elapsed = (Date.now() - play.started_at) / 1000;
  res.json({
    startedAt: new Date(play.started_at).toISOString(),
    secondsLeft: Math.max(0, game.round2(game.SECONDS_PER_QUESTION - elapsed)),
  });
});

// Score one answer. Everything that touches the votes happens inside one transaction.
const scoreAnswer = db.transaction((play, question, rawAnswer, now) => {
  const votes = readVotes(question.id); // distribution BEFORE this player's vote
  const top = game.topAnswers(question, votes, 5);
  const limitMs = (game.SECONDS_PER_QUESTION + game.GRACE_SECONDS) * 1000;

  let result;
  if (rawAnswer === '' || now - play.started_at > limitMs) {
    result = { status: 'timeout', canonical: null, tier: null, percent: null, points: 0 };
  } else {
    const answer = game.findAnswer(question, rawAnswer);
    if (!answer) {
      result = { status: 'invalid', canonical: null, tier: null, percent: null, points: 0 };
    } else {
      const percent = game.shareOf(question, votes, answer.name);
      const tier = game.tierFor(percent);
      result = {
        status: 'ok',
        canonical: answer.name,
        tier: tier.name,
        percent: game.round2(percent),
        points: tier.points,
      };
      queries.addVote.run(question.id, answer.name); // +1 vote AFTER computing the share
    }
  }

  const info = queries.answerPlay.run(
    now, rawAnswer, result.canonical, result.status, result.tier, result.percent, result.points,
    play.player_id, play.play_date, play.question_id
  );
  // 0 changed rows = someone answered in between. Throwing rolls the whole transaction back.
  if (info.changes === 0) throw new HttpError(409, 'Already answered');
  return { result, top };
});

app.post('/api/answer', (req, res) => {
  const { playerId, questionId } = req.body || {};
  let { answer } = req.body || {};
  const today = game.todayString();
  requirePlayer(playerId);
  const question = requireTodayQuestion(questionId, today);

  if (answer === undefined || answer === null) answer = '';
  if (typeof answer !== 'string') throw new HttpError(400, 'answer must be a string');
  answer = answer.trim();
  if (answer.length > MAX_ANSWER_LENGTH) throw new HttpError(400, 'answer is too long');

  const play = queries.getPlay.get(playerId, today, questionId);
  if (!play) throw new HttpError(400, 'Question not started: call /api/question/start first');

  if (play.answered_at !== null) {
    // Repeated answer: return what was saved the first time.
    throw new HttpError(409, 'Already answered', {
      result: toResult(play),
      top: game.topAnswers(question, readVotes(questionId), 5),
      total: queries.totalOfDay.get(playerId, today).total,
    });
  }

  const { result, top } = scoreAnswer(play, question, answer, Date.now());
  res.json({ result, top, total: queries.totalOfDay.get(playerId, today).total });
});

// Today's progress of one player, so the game can continue after a page reload.
app.get('/api/progress', (req, res) => {
  const playerId = req.query.playerId;
  const player = requirePlayer(playerId);
  const today = game.todayString();
  const rows = queries.playsOfDay.all(playerId, today);
  res.json({
    date: today,
    nickname: player.nickname,
    total: queries.totalOfDay.get(playerId, today).total,
    plays: rows.map((row) => ({
      questionId: row.question_id,
      answered: row.answered_at !== null,
      answer: row.raw_answer,
      ...toResult(row),
    })),
  });
});

// Top 10 of today. Player ids are secret, so the list only says whether a row is "you".
app.get('/api/leaderboard', (req, res) => {
  const me = typeof req.query.playerId === 'string' ? req.query.playerId : null;
  const rows = queries.leaderboard.all(game.todayString(), 10);
  res.json(rows.map((row) => ({
    nickname: row.nickname,
    total: row.total,
    isMe: row.player_id === me,
  })));
});

app.get('/api/stats', (req, res) => {
  const today = game.todayString();
  res.json({ date: today, ...queries.stats.get(today) });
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
  console.log(`Rare Answer listening on http://localhost:${PORT} (game time zone ${game.GAME_TZ})`);
});
