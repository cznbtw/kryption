// db.js — SQLite connection, schema and prepared queries.
// better-sqlite3 is synchronous: every query runs to the end before the next line,
// which keeps the code simple and makes transactions easy.

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'game.db');

// Make sure the folder for the database file exists.
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);

// WAL = write-ahead log: readers do not block the writer and vice versa.
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Schema. "IF NOT EXISTS" makes it safe to run on every start.
// Times are stored as numbers: milliseconds since 1970 (Date.now()).
db.exec(`
  CREATE TABLE IF NOT EXISTS players (
    id         TEXT PRIMARY KEY,          -- random UUID, kept in the browser's localStorage
    nickname   TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  -- How many real players gave each answer (all days together).
  CREATE TABLE IF NOT EXISTS answer_votes (
    question_id TEXT NOT NULL,
    answer      TEXT NOT NULL,            -- canonical name from questions.json, e.g. "VS Code"
    count       INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (question_id, answer)
  );

  -- One row per player, per day, per question.
  -- The row is created when the question is shown (started_at)
  -- and filled in when the answer arrives (answered_at and the rest).
  CREATE TABLE IF NOT EXISTS plays (
    player_id   TEXT NOT NULL REFERENCES players(id),
    play_date   TEXT NOT NULL,            -- 'YYYY-MM-DD' in GAME_TZ
    question_id TEXT NOT NULL,
    started_at  INTEGER NOT NULL,
    answered_at INTEGER,                  -- NULL = shown but not answered yet
    raw_answer  TEXT,                     -- exactly what the player typed
    canonical   TEXT,                     -- matched answer name, NULL if invalid/timeout
    status      TEXT,                     -- 'ok' | 'invalid' | 'timeout'
    tier        TEXT,                     -- 'Common' ... 'Legendary', NULL if not ok
    percent     REAL,                     -- share of players with the same answer
    points      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (player_id, play_date, question_id)
  );

  CREATE INDEX IF NOT EXISTS plays_by_date ON plays (play_date);
`);

// Prepared statements: SQL is compiled once, values are passed as "?" parameters.
// Values are never glued into the SQL string, so SQL injection is not possible.
const queries = {
  insertPlayer: db.prepare(
    'INSERT INTO players (id, nickname, created_at) VALUES (?, ?, ?)'
  ),
  getPlayer: db.prepare('SELECT id, nickname FROM players WHERE id = ?'),

  // OR IGNORE: if the row already exists (start called twice), nothing changes,
  // so the timer is not reset.
  startPlay: db.prepare(
    `INSERT OR IGNORE INTO plays (player_id, play_date, question_id, started_at)
     VALUES (?, ?, ?, ?)`
  ),
  getPlay: db.prepare(
    'SELECT * FROM plays WHERE player_id = ? AND play_date = ? AND question_id = ?'
  ),
  // "answered_at IS NULL" guarantees a play can be answered only once.
  answerPlay: db.prepare(
    `UPDATE plays
        SET answered_at = ?, raw_answer = ?, canonical = ?, status = ?,
            tier = ?, percent = ?, points = ?
      WHERE player_id = ? AND play_date = ? AND question_id = ? AND answered_at IS NULL`
  ),
  playsOfDay: db.prepare(
    'SELECT * FROM plays WHERE player_id = ? AND play_date = ?'
  ),
  totalOfDay: db.prepare(
    'SELECT COALESCE(SUM(points), 0) AS total FROM plays WHERE player_id = ? AND play_date = ?'
  ),

  getVotes: db.prepare('SELECT answer, count FROM answer_votes WHERE question_id = ?'),
  // "Upsert": insert with count 1, or add 1 if the row already exists.
  addVote: db.prepare(
    `INSERT INTO answer_votes (question_id, answer, count) VALUES (?, ?, 1)
     ON CONFLICT (question_id, answer) DO UPDATE SET count = count + 1`
  ),

  // Ties: the player who finished earlier ranks higher.
  leaderboard: db.prepare(
    `SELECT p.id AS player_id, p.nickname, SUM(pl.points) AS total
       FROM plays pl JOIN players p ON p.id = pl.player_id
      WHERE pl.play_date = ? AND pl.answered_at IS NOT NULL
      GROUP BY pl.player_id
      ORDER BY total DESC, MAX(pl.answered_at) ASC
      LIMIT ?`
  ),
  stats: db.prepare(
    `SELECT COUNT(DISTINCT player_id) AS players, COUNT(answered_at) AS answers
       FROM plays WHERE play_date = ?`
  ),
};

module.exports = { db, queries, DB_PATH };
