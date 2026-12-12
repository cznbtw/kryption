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
    attempts    INTEGER NOT NULL DEFAULT 0, -- different answers tried (v2)
    last_normalized TEXT,                 -- previous wrong try, to detect repeats (v2)
    PRIMARY KEY (player_id, play_date, question_id)
  );

  CREATE INDEX IF NOT EXISTS plays_by_date ON plays (play_date);

  -- v2: the 5 question ids of each day, frozen on the first request of that day.
  CREATE TABLE IF NOT EXISTS daily_sets (
    play_date    TEXT PRIMARY KEY,        -- 'YYYY-MM-DD'
    question_ids TEXT NOT NULL            -- JSON array, e.g. '["git","os","sql","ai","css"]'
  );

  -- v2: the ONE open practice question of each player (a new question replaces it).
  CREATE TABLE IF NOT EXISTS practice_active (
    player_id       TEXT PRIMARY KEY REFERENCES players(id),
    question_id     TEXT NOT NULL,
    started_at      INTEGER NOT NULL,
    attempts        INTEGER NOT NULL DEFAULT 0,
    last_normalized TEXT
  );

  -- v2: finished practice answers. Kept apart from "plays" so practice never
  -- touches the daily leaderboard.
  CREATE TABLE IF NOT EXISTS practice_plays (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id   TEXT NOT NULL REFERENCES players(id),
    question_id TEXT NOT NULL,
    status      TEXT NOT NULL,            -- 'ok' | 'timeout'
    canonical   TEXT,
    tier        TEXT,
    percent     REAL,
    points      INTEGER NOT NULL DEFAULT 0,
    attempts    INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL
  );
`);

// ---------- Migration for databases created by v1 ----------
// "CREATE TABLE IF NOT EXISTS" does nothing for an existing table, so new columns of an
// old "plays" table must be added by hand. PRAGMA table_info lists the existing columns;
// ALTER TABLE runs only if a column is missing, so this is safe to run on every start.
// (Table and column names cannot be "?" parameters; they are constants here, not user input.)
function addColumnIfMissing(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!columns.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    console.log(`[db] migration: added column ${table}.${column}`);
  }
}
addColumnIfMissing('plays', 'attempts', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('plays', 'last_normalized', 'TEXT');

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
  // "answered_at IS NULL" guarantees a play can be finished only once.
  answerPlay: db.prepare(
    `UPDATE plays
        SET answered_at = ?, raw_answer = ?, canonical = ?, status = ?,
            tier = ?, percent = ?, points = ?, attempts = ?
      WHERE player_id = ? AND play_date = ? AND question_id = ? AND answered_at IS NULL`
  ),
  // A wrong try: count it and remember it; the question stays open.
  retryPlay: db.prepare(
    `UPDATE plays SET attempts = attempts + 1, last_normalized = ?
      WHERE player_id = ? AND play_date = ? AND question_id = ? AND answered_at IS NULL`
  ),

  // The queries below look only at today's set. The last "?" is the set as a JSON array;
  // json_each() turns it into rows, so "IN (SELECT value FROM json_each(?))" means
  // "question_id is one of today's 5 ids".
  // "Finished" = answered_at IS NOT NULL (ok, timeout, or an old v1 'invalid' row).
  playsOfDay: db.prepare(
    `SELECT * FROM plays
      WHERE player_id = ? AND play_date = ?
        AND question_id IN (SELECT value FROM json_each(?))`
  ),
  totalOfDay: db.prepare(
    `SELECT COALESCE(SUM(points), 0) AS total FROM plays
      WHERE player_id = ? AND play_date = ? AND answered_at IS NOT NULL
        AND question_id IN (SELECT value FROM json_each(?))`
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
        AND pl.question_id IN (SELECT value FROM json_each(?))
      GROUP BY pl.player_id
      ORDER BY total DESC, MAX(pl.answered_at) ASC
      LIMIT ?`
  ),
  // ----- practice -----
  // OR REPLACE: a new practice question replaces the open one (one row per player).
  startPractice: db.prepare(
    `INSERT OR REPLACE INTO practice_active (player_id, question_id, started_at, attempts, last_normalized)
     VALUES (?, ?, ?, 0, NULL)`
  ),
  getPracticeActive: db.prepare('SELECT * FROM practice_active WHERE player_id = ?'),
  retryPractice: db.prepare(
    `UPDATE practice_active SET attempts = attempts + 1, last_normalized = ?
      WHERE player_id = ? AND question_id = ?`
  ),
  finishPractice: db.prepare('DELETE FROM practice_active WHERE player_id = ? AND question_id = ?'),
  insertPracticePlay: db.prepare(
    `INSERT INTO practice_plays
       (player_id, question_id, status, canonical, tier, percent, points, attempts, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ),

  getDailySet: db.prepare('SELECT question_ids FROM daily_sets WHERE play_date = ?'),
  // OR IGNORE: if two requests race on the first call of the day, the first one wins.
  insertDailySet: db.prepare('INSERT OR IGNORE INTO daily_sets (play_date, question_ids) VALUES (?, ?)'),
  updateDailySet: db.prepare('UPDATE daily_sets SET question_ids = ? WHERE play_date = ?'),

  stats: db.prepare(
    `SELECT COUNT(DISTINCT player_id) AS players, COUNT(*) AS answers
       FROM plays
      WHERE play_date = ? AND answered_at IS NOT NULL
        AND question_id IN (SELECT value FROM json_each(?))`
  ),
};

module.exports = { db, queries, DB_PATH };
