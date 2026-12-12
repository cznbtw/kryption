# Kryption

A daily IT trivia web game. Every day all players get the same 5 prompts, such as "Name a Git command", with 20 seconds for each. Many answers are correct, and **the rarer your correct answer is among all players, the more points it gives.**

A wrong answer does not end the question: you can try again until the time runs out, and small typos get a "did you mean ...?" hint. Besides the daily round there is an unlimited **practice mode** with random prompts from the whole pool (80 prompts now, each easy, medium or hard).

- Front end: plain HTML, CSS and JavaScript (no framework, no build step)
- Server: Node.js and Express 4
- Storage: SQLite through `better-sqlite3`
- Deployment: AWS EC2 (Ubuntu), PM2 and Nginx

| Start | Question | Feedback (Legendary) | End |
|---|---|---|---|
| ![start](docs/screenshots/kryption_start.png) | ![question](docs/screenshots/kryption_question.png) | ![feedback](docs/screenshots/kryption_feedback_legendary.png) | ![end](docs/screenshots/kryption_end.png) |

More feedback: [Common](docs/screenshots/kryption_feedback_common.png) · [Rare](docs/screenshots/kryption_feedback_rare.png)

Mobile (360 px): [start](docs/screenshots/kryption_start_mobile.png) · [question](docs/screenshots/kryption_question_mobile.png) · [Common](docs/screenshots/kryption_feedback_common_mobile.png) · [Rare](docs/screenshots/kryption_feedback_rare_mobile.png) · [Legendary](docs/screenshots/kryption_feedback_legendary_mobile.png) · [end](docs/screenshots/kryption_end_mobile.png)

Design labs: [fonts](docs/font-lab.html) ([1](docs/screenshots/font_lab_1.png), [2](docs/screenshots/font_lab_2.png), [3](docs/screenshots/font_lab_3.png)) · [tier block](docs/tier-lab.html) ([A](docs/screenshots/tier_lab_a.png), [B](docs/screenshots/tier_lab_b.png))

Effects: [Rare](docs/screenshots/fx_rare.png) · [Legendary](docs/screenshots/fx_legendary.png) · [reduced motion](docs/screenshots/fx_reduced_motion.png)

---

## Run locally

You need Node.js 20 or newer.

```bash
npm install
npm start
```

Then open http://localhost:3000. The database file `data/game.db` is created automatically on first start. A database from v1 is upgraded automatically (see [Database](#database-sqlite-wal-mode)). To reset all data, stop the server and delete `data/game.db*`.

Run the unit tests (Node's built-in test runner, no extra packages):

```bash
npm test
```

Browser test for sounds and effects (Playwright, headless Chromium). It starts its own server
on a temporary database and saves the `fx_*.png` screenshots to `docs/screenshots/`:

```bash
npx playwright install chromium --only-shell   # once
npm run test:e2e
```

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port of the Node server |
| `DB_PATH` | `data/game.db` | path of the SQLite file |
| `GAME_TZ` | `Asia/Seoul` | time zone that defines "today" and when the next round starts (midnight) |
| `NODE_ENV` | – | set to `production` by PM2 |

Example: `PORT=4000 GAME_TZ=Europe/Berlin npm start`

---

## Project structure

```
server.js              Express app: middleware, API routes, validation, shared answer transaction
db.js                  SQLite connection, schema, safe migration and prepared queries
game.js                game rules: exact match, checkAnswer (ok/retry/timeout), daily pick, rarity, tiers
normalize.js           the one normalization used everywhere
suggest.js             "did you mean": Damerau-Levenshtein distance + rules
data/questions.json    the question pool: prompts with a difficulty, answers from most to least popular
test/                  unit tests (node --test)
public/index.html      the single page with three screens: start (menu), game, end
public/style.css       the theme: fonts, type scale, tier styles
public/fonts/          self-hosted woff2 fonts + their licenses (built by scripts/build-fonts.py)
public/app.js          browser logic: modes, screens, timer, retries, fetch calls, rendering
public/sound.js        all sounds, generated with the Web Audio API (global object Sound)
public/fx.js           canvas background effects for Rare and Legendary (global object FX)
scripts/fx-e2e.js      Playwright browser test for sounds and effects (npm run test:e2e)
scripts/screenshots.js Playwright screenshots + font, request and focus checks (npm run screenshots)
scripts/build-fonts.py makes the small font files in public/fonts/ (fonttools)
docs/font-lab.html     font pairings that were compared (design reference, not served)
docs/tier-lab.html     the two tier block concepts (design reference, not served)
ecosystem.config.js    PM2 config
deploy/kryption.nginx.conf  Nginx reverse proxy example
```

## How it works

### Two modes

| | Daily round | Practice |
|---|---|---|
| Questions | the same 5 for everybody, frozen for the day | 5 random ones per round from the whole pool |
| How often | once per day | unlimited |
| Leaderboard | yes | no |
| Adds votes (changes rarity) | yes | **no** |
| Stored in | `plays` | `practice_active` (open question) + `practice_plays` (results) |
| Endpoints | `/api/question/start`, `/api/answer` | `/api/practice/question`, `/api/practice/answer` |

Both modes use the same rules for answers (ok / retry / timeout, 20 + 3 s, attempt cap), implemented once in `game.checkAnswer()` and `handleAnswer()` in `server.js`. Practice calculates tier and points from the current distribution, but it never adds a vote, so spamming practice cannot distort the rarity.

### Rules step by step

1. **Daily set.** `game.js` turns the date (`YYYY-MM-DD` in `GAME_TZ`) into a number with a hash function and uses it as the seed of a small pseudo-random generator. A Fisher-Yates shuffle with this generator orders the question list; walking that order, the server takes the first **2 easy, 2 medium and 1 hard** question and shows them in that order (easy first). On the **first request of a day** the 5 ids are stored in `daily_sets`, and later requests read them from there. That way, adding questions to `questions.json` and restarting the server mid-day does not change today's set. If a stored id no longer exists, it is replaced by the next unused id of the same shuffled order (deterministic) and a warning is logged.
2. **Normalization.** Answers are compared after `NFKC`, lower case, and removing everything except `a-z 0-9 + #` and Korean syllables `가-힣`. That way `VS-Code`, `vs code` and `vscode` are the same, as are `<div>` and `div`, or `.py` and `py`, and `카톡` still works. At start-up a lookup map (normalized spelling → answer) is built for every question from the name and the aliases.
3. **Rarity.** Each answer has a `seed` (estimated popularity) plus the real votes stored in `answer_votes`. The seed is not written in `questions.json`: the answers there are listed from the most to the least popular, and `game.js` turns the place `k` into a seed with Zipf's law, `seed ∝ 1 / k^s`, with `s` = 1.25 for easy, 1.1 for medium and 0.95 for hard questions (easy questions have one obvious answer, hard ones spread the votes). The **last 3 answers** of every list are deep cuts with a tiny seed. The seeds of a question add up to 100.
   
   `share = (seed + votes) / Σ(seed + votes of all answers) × 100`.
   The share is computed **before** the player's own vote is added, and then the vote is incremented. Because of the seeds, the percentages make sense from the very first player.
4. **Tiers.**

   | Tier | Share | Points | Square |
   |---|---|---|---|
   | Legendary | < 0.5 %, and one of the 3 rarest answers of the prompt | 100 | 🟨 |
   | Rare | 0.5–4 % (or below 0.5 % but not one of the 3 rarest) | 80 | 🟪 |
   | Uncommon | 4–10 % | 50 | 🟩 |
   | Familiar | 10–25 % | 30 | 🟦 |
   | Common | ≥ 25 % | 10 | ⬜ |
   | timeout | – | 0 | ⬛ |

   Why the extra Legendary rule: long answer lists have dozens of answers below 0.5 %. Without the limit most correct answers in a long list would be Legendary. With it, each prompt has at most 3 Legendary answers ("rarest" = the smallest seed + votes), so Legendary stays much rarer than Rare.

5. **Server-side timer.** When a question is shown, the server stores `started_at`: in `plays` for the daily round (`INSERT OR IGNORE`, so a reload does not reset the timer), and in `practice_active` for practice. Every answer is checked against `started_at`. After 20 + 3 seconds (3 s of grace for the network) the question is saved as `timeout` with 0 points, **even if the text is correct**. The browser's timer is only for display; the server decides.
6. **Several attempts.** One question ends only with a recognized answer or with the time limit. The checks, in order:
   1. empty text or time over → `timeout` (saved, 0 points);
   2. 30 different wrong tries already → HTTP `429` (the question stays open, the timer keeps running);
   3. exact match after normalization → `ok` (saved with tier and points, `attempts` = wrong tries + 1);
   4. otherwise → `retry` with at most one `suggestion` (see below). Nothing is saved except the attempt counter. If the text equals the previous wrong try, `repeat: true` and the counter does not grow.
7. **One result per question.** The primary key `(player_id, play_date, question_id)` allows only one row. The finishing `UPDATE … WHERE answered_at IS NULL` changes it only once. Later answers get `409` with the saved result.
8. **Transaction.** "Read the vote distribution → compute share → +1 vote → save the result" runs inside one `db.transaction(...)`, so it is all or nothing.

### "Did you mean ...?"

`suggest.js` compares the typed text with every written form (name and aliases) of the question's answers, after the same normalization. Distance = **Damerau-Levenshtein** (optimal string alignment): insert, delete or replace one letter, or swap two neighbour letters, each costs 1 typo.

| Rule | Value |
|---|---|
| typed text (normalized) | at least 3 characters, else no hint |
| candidates | never shorter than 3 characters (`ls`, `cd`, `X` are never suggested) |
| allowed typos | 1 if the longer word has ≤ 5 characters, 2 if it is longer |
| tie | the answer with the higher `seed` wins |
| result | the written form that matched, e.g. `git push`, `Python`, `Stack Overflow` |

Examples: `git pusj` → `git push`, `pyton` → `Python`, `javscript` → `JavaScript`, `xyzzy` → none.

A suggestion is only a hint: it never gives points by itself. The player clicks `yes ↵` (or presses Enter again on the same text), and the client sends the suggestion as a normal answer. The server returns at most one suggestion and never a list, so the answer list cannot leak. The 30-try cap stops scripts that would try to guess it.

### A request from the browser to the database and back (answering)

```
app.js  submitAnswer()
  └─ fetch POST /api/answer {playerId, questionId, answer}
       └─ Nginx :80 ──proxy──> Node/Express :3000
            ├─ rate limit middleware (240 req/min per IP)
            ├─ express.json (max 2 KB)
            ├─ validate player (UUID + exists), question (in today's set), answer (string ≤ 100)
            └─ handleAnswer transaction (SQLite) → game.checkAnswer()
                 retry:   UPDATE plays SET attempts+1, last_normalized
                 ok:      SELECT votes → share/tier → INSERT vote (+1) → UPDATE plays
                 timeout: UPDATE plays (0 points)
       <── JSON {result:{status:'retry', suggestion, repeat}, attempts, secondsLeft}
           or   {result:{status:'ok'|'timeout', ...}, top, total}
  └─ showRetry() (shake, chips, "did you mean") or showFeedback(), all with textContent
```

---

## API

All responses are JSON. Errors look like `{"error": "message"}`.

| Method | URL | Body / query | Returns |
|---|---|---|---|
| POST | `/api/player` | `{nickname}`: 1–16 chars, letters (incl. Korean), digits, space, `_`, `-` | `201 {playerId, nickname}` |
| GET | `/api/daily` | – | `{date, secondsPerQuestion, questions:[{id,text,ko}], nextRoundAt}` |
| POST | `/api/question/start` | `{playerId, questionId}` | `{startedAt, secondsLeft, attempts}` |
| POST | `/api/answer` | `{playerId, questionId, answer}` | finished: `{result:{status,canonical,tier,percent,points}, top:[{name,percent}], total}`<br>retry: `{result:{status:'retry', suggestion, repeat}, attempts, secondsLeft}` |
| POST | `/api/practice/question` | `{playerId, exclude:[questionIds]}` | `{id, text, ko, secondsPerQuestion}` (starts the timer) |
| POST | `/api/practice/answer` | `{playerId, questionId, answer}` | same as `/api/answer` without `total` |
| GET | `/api/progress` | `?playerId=` | `{date, nickname, total, plays:[{questionId, answered, answer, attempts, status, canonical, tier, percent, points}]}` |
| GET | `/api/leaderboard` | optional `?playerId=` | top 10 `[{nickname, total, isMe}]` |
| GET | `/api/stats` | – | `{date, players, answers, totalQuestions}` |

`status` is `ok`, `retry` (not recognized, question still open) or `timeout` (empty or too late). Rows from v1 may also contain `invalid`; they count as finished with 0 points. Progress, totals, the leaderboard and stats count only **finished** plays of **today's set**.

`/api/practice/question` picks with `crypto.randomInt` among the ids not in `exclude`. If every id is excluded, the exclusion is ignored. A new call replaces the player's open practice question.

| Code | When |
|---|---|
| 400 | bad JSON, bad nickname, `playerId` not a UUID, answer not a string or too long, answer before start, bad `exclude` |
| 404 | unknown player, question not in today's set, no open practice question with this id, unknown `/api` route |
| 409 | question already finished (the body also contains the saved `result`) |
| 413 | body larger than 2 KB |
| 429 | more than 240 requests per minute from one IP, or 30 different wrong tries on one question |
| 500 | unexpected server error |

The answer lists in `questions.json` are **never** sent to the browser. `/api/daily` returns only `id`, `text` and `ko`.

## Database (SQLite, WAL mode)

```sql
players(id TEXT PK,          -- UUID
        nickname TEXT,
        created_at INTEGER)  -- ms since 1970

answer_votes(question_id TEXT, answer TEXT, count INTEGER,
             PRIMARY KEY (question_id, answer))   -- real votes, all days together

plays(player_id, play_date 'YYYY-MM-DD', question_id,
      started_at, answered_at,          -- ms; answered_at NULL = question still open
      raw_answer, canonical, status, tier, percent, points,
      attempts,                         -- v2: different answers tried (final count when finished)
      last_normalized,                  -- v2: previous wrong try, to detect repeats
      PRIMARY KEY (player_id, play_date, question_id))

daily_sets(play_date TEXT PK,           -- v2: the frozen 5 ids of each day
           question_ids TEXT)           -- JSON array, e.g. '["git","os","sql","ai","css"]'

practice_active(player_id TEXT PK,      -- v2: ONE open practice question per player
                question_id, started_at, attempts, last_normalized)

practice_plays(id INTEGER PK AUTOINCREMENT,  -- v2: finished practice answers
               player_id, question_id, status, canonical, tier, percent, points,
               attempts, created_at)
```

**Migration from v1.** On every start `db.js` reads the existing columns with `PRAGMA table_info(plays)` and runs `ALTER TABLE plays ADD COLUMN ...` only for a missing column. New tables use `CREATE TABLE IF NOT EXISTS`. An old `game.db` keeps working and keeps its data. Old `invalid` rows are shown as "no points".

All queries with values are prepared statements with `?` parameters (see `db.js`), so SQL injection is not possible. The only SQL built from strings is the migration, and its table and column names are constants in the code, never user input.

---

## Adding questions

1. Edit `data/questions.json`. Each prompt looks like this:
   ```json
   { "id": "git", "text": "Name a Git command", "ko": "Git 명령어를 말해 보세요", "difficulty": "medium",
     "answers": [ { "name": "commit" }, { "name": "push" }, ..., { "name": "range-diff" } ] }
   ```
2. Restart the server: `pm2 restart kryption` (locally: stop and `npm start` again).

Rules:
- `id` must be unique in the whole file and should never change (votes and plays refer to it).
- An alias must not repeat inside one question, also not after normalization. The server logs a warning for an ambiguous spelling.
- `difficulty` is `easy`, `medium` or `hard` (the server refuses to start without it). Keep at least 2 easy, 2 medium and 1 hard question.
- **Order matters:** list answers from the most to the least popular; the seeds come from the order. The last 3 answers are the Legendary deep cuts. Aim for 30-50 answers per prompt.
- Never rename an existing answer `name`: the votes in `answer_votes` are stored by name. Add a new spelling as an alias instead.
- New Korean text needs new Hangul in the font subset: run `python3 scripts/build-fonts.py <font folder>` (see [Fonts](#fonts)).
- Normalization removes spaces and punctuation except `+` and `#`, and lower-cases everything. So `VS Code`, `vs-code` and `vscode` need no separate aliases, but real alternative names do (`visual studio code`).
- Today's daily set does not change after a restart (`daily_sets`). New questions can appear from tomorrow on, and immediately in practice.

---

## Sound and effects

All sounds are **generated in code** with the Web Audio API (`public/sound.js`): oscillators
(sine, triangle, square, sawtooth) or a short noise burst, each shaped by a gain envelope
(fast fade in, fade out, so there are no clicks). There are no audio files, no libraries and
nothing to license. One shared `AudioContext` is created on the first click or key press,
because browsers block audio before a user gesture. Master volume is 0.25. If Web Audio is
missing or blocked, the game simply stays silent.

| Tier | Sound | Background effect (`public/fx.js`) |
|---|---|---|
| Common | one soft low note (E4, 150 ms) | – |
| Familiar | two rising notes (G4 → C5) | – |
| Uncommon | three-note major arpeggio (C5 E5 G5) | – |
| Rare | four-note arpeggio up to C6 + shimmering high overtone + short echo | aurora waves from the bottom + 40 glowing particles, 2.5 s |
| Legendary | fanfare: pickup note, full C major chord + sub-bass, fast sparkling run up to C8, long echo tail (~1.8 s) | golden flash, 3 fireworks bursts, falling confetti, pulsing badge, 3.5 s |
| timeout | two descending notes (330 → 220 Hz) | – |

Other sounds: a soft key tick while typing (lower for Backspace/Delete, at most one per 35 ms),
a rising two-note blip when "did you mean" appears, a low buzz for a wrong answer, a quiet tick
per second in the last 5 seconds, a tiny click for navigation buttons, and one quiet blip per
square on the end screen (higher for rarer tiers). A new tier sound fades out the previous one,
so two big sounds never overlap.

**Mute.** The `sound: on` / `sound: off` button in the window's title bar. The choice is saved
in `localStorage` (`soundMuted`). When muted, no audio nodes are created at all.

**Effects.** One `<canvas id="fx-canvas">` lies behind the game window (`pointer-events: none`,
so it never blocks clicks). An effect starts one `requestAnimationFrame` loop that moves and
draws simple particle arrays (at most 300 particles). When the effect is over, or the player
clicks `next` / `finish` or changes the screen, the loop stops completely and the canvas is
cleared. In a hidden tab the browser stops the frames, so the effect pauses.

**Reduced motion.** With `prefers-reduced-motion: reduce` there is no canvas animation, no
shaking and no pulsing: Rare and Legendary badges only get a static colored glow. Sound is not
affected by this setting; the mute button controls sound.

---

## Changes in v2

- **Several attempts per question:** a wrong answer returns `retry`, and the question ends only with a recognized answer or the time limit. The number of attempts is stored (`plays.attempts`). Repeated text is not counted, and 30 different wrong tries give `429`.
- **"Did you mean ...?"** (`suggest.js`, Damerau-Levenshtein) with one clickable hint, never more.
- **Practice mode:** unlimited rounds of random prompts, no votes, no leaderboard (`/api/practice/*`, `practice_active`, `practice_plays`). The best round is kept in `localStorage`.
- **40 prompts** in the pool. Korean aliases work, because normalization keeps `가-힣`.
- **Frozen daily set** in `daily_sets`: adding questions mid-day does not change today's questions.
- **Safe DB migration** for v1 databases.
- Progress, totals, the leaderboard and stats count only finished plays of today's set.
- Rate limit raised to 240 requests per minute per IP.
- `npm test` with Node's built-in test runner (`test/suggest.test.js`, `test/game.test.js`).
- Removed: the final "invalid" result and its ⬛. ⬛ now means timeout only.

### Update 3: sound and effects (front end only)

- Synthesized sounds with the Web Audio API (`public/sound.js`) and a mute button in the title bar.
- Canvas background effects for Rare and Legendary answers (`public/fx.js`), pulsing Legendary badge.
- `prefers-reduced-motion`: static badge glow instead of animations (since Update 4 only Legendary glows).
- Playwright browser test `npm run test:e2e` (`scripts/fx-e2e.js`), `playwright` as a dev dependency.
- No changes to the server, the API or the database.

### Update 4: Kryption (name and visual design, front end only)

- **New name:** "Rare Answer" is now **Kryption** (`kryption` for the package, PM2 process, Nginx file and the repository `github.com/cznbtw/kryption`). The tier called "Rare" keeps its name. The daily-question seed in `game.js` keeps the old string on purpose, so the questions of every day stay the same. The database file is still `data/game.db`.
- **Typography:** two families plus a Korean subset, all self-hosted (no Google Fonts at runtime), see [Fonts](#fonts).
- **Wordmark:** "Kryption" in Unbounded; each letter is lighter than the one before (900 to 330), so the name "gets rarer" as you read it. No blinking cursor any more.
- **Tier block:** the row of pill chips is now a scoring table (`<table>` with a caption): the tier name gets heavier with rarity, the threshold has a bar on a 0-30 % scale, and the points are large. Legendary alone has a gold finish with a slow shimmer.
- The same language is used for the tier name after an answer (with the answer's own share on the scale), the five end squares (they show the points) and the summary rows (hairline rules instead of a colored left border).
- `npm run screenshots` (`scripts/screenshots.js`) for the README screenshots and checks.
- No changes to game logic, the API or the database.

### Update 5: more prompts, longer answer lists, difficulty

- **80 prompts** (40 new) with **30-50 accepted answers** each (3,334 in total, before: about 830), including Korean services and Korean spellings (for example `Naver` and `네이버` for the Whale browser).
- **Difficulty:** every prompt is easy, medium or hard. A daily round is 2 easy, 2 medium, 1 hard, easy first. The game screen shows 1-3 bars and the word.
- **Legendary is rare again:** below 0.5 % and only the 3 rarest answers of a prompt; other very rare answers are Rare. Before, Legendary was "below 1 %" and long lists made it the most common tier (334 Legendary vs 241 Rare answers).
- **Seeds from the order** of the answers (Zipf's law), so lists are easy to extend: insert an answer at the right place.
- The Korean font subset was rebuilt (452 Hangul syllables). New unit tests for seeds, the Legendary limit and the daily mix.
- All old answer names and aliases were kept, so existing votes and plays still match.

## Fonts

| Role | Font | Used for |
|---|---|---|
| display | Unbounded (variable 300–900) | wordmark, prompts, tier names, points, total |
| text and data | Martian Mono (variable weight and width) | body text at 87.5 % width, input, buttons, numbers; the timer at 112.5 % |
| Korean | "Kryption Hangul": a Pretendard subset | Hangul in prompts and notes; other characters (for example in nicknames) fall back to Apple SD Gothic Neo / Malgun Gothic |

All three are under the SIL Open Font License; the licenses are in `public/fonts/`. Pretendard's license reserves its name for the original font, so the subset has its own name. The files are subsets (Latin only, or only the Hangul syllables the game uses: 452 after Update 5), about 105 KB on a first load (the Korean bold file, 29 KB more, loads only where bold Hangul appears). The two Latin files are preloaded, use `font-display: swap`, and size-adjusted local fallbacks keep the layout from jumping when the fonts arrive. Changing numbers use `font-variant-numeric: tabular-nums`.

Rebuild after adding questions with new Korean text:
```bash
pip install fonttools brotli
python3 scripts/build-fonts.py <folder with the source fonts>
```

---

## Deploy to AWS EC2 (Ubuntu 24.04)

### 1. Create the instance
- EC2 → Launch instance → Ubuntu Server 24.04 LTS, `t2.micro`/`t3.micro` (free tier is fine), create or choose a key pair.
- **Security group inbound rules:** SSH `22` (preferably only your IP) and HTTP `80` (0.0.0.0/0). Do **not** open 3000: Node should only be reached through Nginx.

### 2. Push the code to GitHub (on your computer)
Create an empty repository (private is fine) and push `main`:
```bash
git remote add origin git@github.com:cznbtw/kryption.git
git push -u origin main
```
For a private repo, on the server run `ssh-keygen -t ed25519` and add `~/.ssh/id_ed25519.pub` to the repo as a read-only **Deploy key** (GitHub → Settings → Deploy keys).

### 3. Connect and run the setup script (once)
```bash
chmod 400 your-key.pem
ssh -i your-key.pem ubuntu@<EC2_PUBLIC_IP>
sudo apt update && sudo apt install -y git
git clone git@github.com:cznbtw/kryption.git ~/kryption && cd ~/kryption
bash deploy/setup.sh
```
`deploy/setup.sh` installs Node 22, Nginx, PM2 and sqlite3, adds 1 GB swap, installs dependencies without dev packages (no Playwright browser on the server), enables the Nginx config, starts the app with PM2 (and on every boot), and adds a nightly database backup. Then open `http://<EC2_PUBLIC_IP>/`.

Useful: `pm2 status`, `pm2 logs kryption`, `pm2 restart kryption`.

### 4. Update after code changes
Automatic: `deploy/autoupdate.sh` runs from cron every minute. When `origin/main` has new commits it runs `deploy/update.sh`, so a `git push` to `main` is live within about a minute. Log: `~/kryption/autoupdate.log`.

Manual, if needed:
```bash
cd ~/kryption && bash deploy/update.sh
```

### 5. Backups
`deploy/backup.sh` runs every night at 03:00 and writes `backups/game-YYYY-MM-DD.db` (kept 14 days). Copy one to your computer:
```bash
scp -i your-key.pem ubuntu@<EC2_PUBLIC_IP>:kryption/backups/game-*.db .
```
These backups live on the same disk: terminating the instance deletes them too.

### 6. Tips
- Allocate an **Elastic IP** and associate it with the instance so the address survives a stop/start (free while attached to a running instance).
- Set a **budget alert** (Billing → Budgets, e.g. $1) to catch any charge early.
- HTTPS: point a domain at the IP, then `sudo apt install -y certbot python3-certbot-nginx && sudo certbot --nginx -d <your-domain>` and open port 443.

### 7. Renaming on the server (AWS)

The project was called "Rare Answer" (`rare-answer`) before Update 4. A server set up before that still has the folder `~/rare-answer`, the PM2 process `rare-answer`, the Nginx site `rare-answer` and the old Git remote. Steps to move it to the new name:

**Order matters.** First merge the rename into `main` and push. Auto-deploy pulls the new code within a minute, but its restart step fails, because `deploy/update.sh` now restarts a process called `kryption` that does not exist yet. The old `rare-answer` process keeps serving the site, so nothing breaks. Then run the steps below. The site is down only for the few seconds between `pm2 delete` and `pm2 start`.

```bash
# 1. New remote. The repo is private and the server uses its SSH deploy key, so use the SSH URL
#    (an https URL would ask for a password and auto-deploy would fail).
cd ~/rare-answer
git remote set-url origin git@github.com:cznbtw/kryption.git
git fetch origin && git status          # should say "up to date with 'origin/main'"

# 2. Rename the folder and the PM2 process.
pm2 delete rare-answer
cd ~ && mv ~/rare-answer ~/kryption && cd ~/kryption
pm2 start ecosystem.config.js           # starts "kryption"; PM2 resolves server.js next to the config file, so no cwd is needed
pm2 save

# 3. Cron jobs point to the old folder: rewrite the paths.
crontab -l | sed 's|/rare-answer/|/kryption/|g' | crontab -
crontab -l

# 4. Nginx: new site file, remove the old one.
sudo cp deploy/kryption.nginx.conf /etc/nginx/sites-available/kryption
sudo ln -sf /etc/nginx/sites-available/kryption /etc/nginx/sites-enabled/kryption
sudo rm -f /etc/nginx/sites-enabled/rare-answer /etc/nginx/sites-available/rare-answer
sudo nginx -t && sudo systemctl reload nginx

# 5. Check.
pm2 status                              # kryption: online
curl -s http://127.0.0.1/api/daily | head -c 200
```

GitHub redirects the old URL `github.com/cznbtw/rare-answer` to the new one, so old clones keep working for now, but use `github.com/cznbtw/kryption` everywhere: the redirect stops if a new repository named `rare-answer` is ever created in the account. The database file `data/game.db` keeps its name, so all scores and votes move with the folder.

---

## Known limitations

- **No login.** A player is identified only by the `playerId` in `localStorage`. Clearing storage, using another browser, or "not you?" lets someone play the day again under a new name. Nicknames are not unique.
- **Single process.** SQLite and the in-memory rate limit are designed for one Node process (`instances: 1` in PM2). The rate-limit counters reset when the server restarts.
- **Midnight edge case.** If a daily question is started just before midnight and answered after it, the answer is checked against the new day and is rejected.
- **Seeds are estimates.** Shares come from guessed seed values plus real votes. With few players the seeds dominate the percentages.
- **Question pool.** 80 prompts (27 easy, 27 medium, 26 hard); a daily round takes 1 hard prompt of 26, so a hard prompt comes back about every 26 days, an easy or medium one about every 13 days. Votes are counted across all days.
- **Seeds come from the list order**, not from real statistics; the real votes slowly take over as more people play.
- **Repeat detection** compares with the previous wrong try only, so `a`, `b`, `a` counts as three different attempts.
- **Practice is not resumed** after a page reload (the round starts again from the menu). The best practice score lives only in this browser.
- **Practice is not limited:** a player could practise a prompt before it appears in a daily round. Practice adds no votes, so rarity stays fair.
- **HTTP only.** The example Nginx config has no HTTPS. "Copy result" then uses a fallback method because the Clipboard API needs a secure context. HTTPS can be added with a domain and `certbot --nginx`.
- **Effects on phones.** The canvas lies behind the game window. On a narrow screen the window covers almost everything, so only the edges of the Rare and Legendary effects are visible; the badge glow and the sound still mark the reward.
- **Hangul outside the subset** (for example in a Korean nickname) is drawn by the system Korean font, which can look a little different from the Pretendard subset.
