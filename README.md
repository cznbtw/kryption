# Rare Answer

A daily IT trivia web game. Every day all players get the same 5 prompts, such as "Name a Git command", with 20 seconds for each. Many answers are correct, and **the rarer your correct answer is among all players, the more points it gives.**

- Front end: plain HTML, CSS and JavaScript (no framework, no build step)
- Server: Node.js and Express 4
- Storage: SQLite through `better-sqlite3`
- Deployment: AWS EC2 (Ubuntu), PM2 and Nginx

| Start | Game | Feedback | End |
|---|---|---|---|
| ![start](docs/screenshots/1-start.jpg) | ![game](docs/screenshots/2-game.jpg) | ![feedback](docs/screenshots/3-feedback.jpg) | ![end](docs/screenshots/4-end.jpg) |

Mobile (360–375 px): [start](docs/screenshots/5-mobile-start.jpg) · [feedback](docs/screenshots/6-mobile-feedback.jpg) · [end](docs/screenshots/7-mobile-end.jpg)

---

## Run locally

You need Node.js 20 or newer.

```bash
npm install
npm start
```

Then open http://localhost:3000. The database file `data/game.db` is created automatically on first start. To reset all data, stop the server and delete `data/game.db*`.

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
server.js              Express app: middleware, API routes, validation, scoring transaction
db.js                  SQLite connection, schema (CREATE TABLE) and prepared queries
game.js                game rules: normalization, daily question pick, rarity share, tiers
data/questions.json    the question bank (prompts + accepted answers with seed popularity)
public/index.html      the single page with three screens: start, game, end
public/style.css       the "terminal" theme
public/app.js          browser logic: screens, timer, fetch calls, rendering
ecosystem.config.js    PM2 config
deploy/nginx.conf      Nginx reverse proxy example
```

## How it works

1. **Daily set.** `game.js` turns today's date (`YYYY-MM-DD` in `GAME_TZ`) into a number with a hash function and uses it as the seed of a small pseudo-random generator. A Fisher-Yates shuffle with this generator orders the question list, and the first 5 questions are today's set. The same date always gives the same 5 questions, so nothing has to be stored.
2. **Normalization.** Answers are compared after `NFKC`, lower case, and removing everything except `a-z 0-9 + #`. That way `VS-Code`, `vs code` and `vscode` are the same, as are `<div>` and `div`, or `.py` and `py`. At start-up a lookup map (normalized spelling → answer) is built for every question from the name and the aliases.
3. **Rarity.** Each answer has a `seed` (estimated popularity) plus the real votes stored in `answer_votes`:
   `share = (seed + votes) / Σ(seed + votes of all answers) × 100`.
   The share is computed **before** the player's own vote is added, and then the vote is incremented. Because of the seeds, the percentages make sense from the very first player.
4. **Tiers.**

   | Tier | Share | Points | Square |
   |---|---|---|---|
   | Legendary | < 1 % | 100 | 🟨 |
   | Rare | 1–4 % | 80 | 🟪 |
   | Uncommon | 4–10 % | 50 | 🟩 |
   | Familiar | 10–25 % | 30 | 🟦 |
   | Common | ≥ 25 % | 10 | ⬜ |
   | invalid / timeout | – | 0 | ⬛ |

5. **Server-side timer.** When a question is shown, the browser calls `/api/question/start`, which inserts a `plays` row with `started_at`. `INSERT OR IGNORE` means a second call (for example after a reload) does not reset the timer. If the answer arrives more than 20 + 3 seconds after `started_at` (3 s of grace for the network), it is saved as `timeout` with 0 points. The browser's timer is only for display; the server decides.
6. **One answer per question.** The primary key `(player_id, play_date, question_id)` allows only one row. The answer `UPDATE … WHERE answered_at IS NULL` changes it only once. A second answer gets `409` with the saved result.
7. **Transaction.** "Read the vote distribution → save the play → +1 vote" runs inside one `db.transaction(...)`, so it is all or nothing.

### A request from the browser to the database and back (answering)

```
app.js  submitAnswer()
  └─ fetch POST /api/answer {playerId, questionId, answer}
       └─ Nginx :80 ──proxy──> Node/Express :3000
            ├─ rate limit middleware (120 req/min per IP)
            ├─ express.json (max 2 KB)
            ├─ validate player (UUID + exists), question (in today's set), answer (string ≤ 100)
            └─ scoreAnswer transaction (SQLite)
                 SELECT votes → compute share/tier → INSERT vote (+1) → UPDATE plays
       <── JSON {result, top, total}
  └─ showFeedback() renders badge, points and chart with textContent
```

---

## API

All responses are JSON. Errors look like `{"error": "message"}`.

| Method | URL | Body / query | Returns |
|---|---|---|---|
| POST | `/api/player` | `{nickname}`: 1–16 chars, letters (incl. Korean), digits, space, `_`, `-` | `201 {playerId, nickname}` |
| GET | `/api/daily` | – | `{date, secondsPerQuestion, questions:[{id,text,ko}], nextRoundAt}` |
| POST | `/api/question/start` | `{playerId, questionId}` | `{startedAt, secondsLeft}` |
| POST | `/api/answer` | `{playerId, questionId, answer}` | `{result:{status,canonical,tier,percent,points}, top:[{name,percent}], total}` |
| GET | `/api/progress` | `?playerId=` | `{date, nickname, total, plays:[{questionId, answered, answer, status, canonical, tier, percent, points}]}` |
| GET | `/api/leaderboard` | optional `?playerId=` | top 10 `[{nickname, total, isMe}]` |
| GET | `/api/stats` | – | `{date, players, answers}` |

`status` is `ok`, `invalid` (unknown answer) or `timeout` (empty or too late).

| Code | When |
|---|---|
| 400 | bad JSON, bad nickname, `playerId` not a UUID, answer not a string or too long, answer before start |
| 404 | unknown player, question not in today's set, unknown `/api` route |
| 409 | question already answered (the body also contains the saved `result`) |
| 413 | body larger than 2 KB |
| 429 | more than 120 requests per minute from one IP |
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
      started_at, answered_at,          -- ms; answered_at NULL = not answered yet
      raw_answer, canonical, status, tier, percent, points,
      PRIMARY KEY (player_id, play_date, question_id))
```

All queries are prepared statements with `?` parameters (see `db.js`). SQL is never built from strings, so SQL injection is not possible.

---

## Deploy to AWS EC2 (Ubuntu 24.04)

### 1. Create the instance
- EC2 → Launch instance → Ubuntu Server 24.04 LTS, `t2.micro`/`t3.micro` (free tier is fine), create or choose a key pair.
- **Security group inbound rules:** SSH `22` (preferably only your IP) and HTTP `80` (0.0.0.0/0). Do **not** open 3000: Node should only be reached through Nginx.

### 2. Connect and install Node 22, Nginx, PM2
```bash
ssh -i your-key.pem ubuntu@<EC2_PUBLIC_IP>

sudo apt update && sudo apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs nginx git build-essential
sudo npm install -g pm2
node -v   # v22.x
```
(`build-essential` is only needed if `better-sqlite3` has to compile itself. Usually it downloads a prebuilt binary.)

### 3. Get the code and install dependencies
```bash
cd ~
git clone <YOUR_REPO_URL> rare-answer
cd rare-answer
npm ci --omit=dev
```

### 4. Start with PM2
```bash
pm2 start ecosystem.config.js
pm2 save                 # remember the process list
pm2 startup              # prints a "sudo env PATH=... pm2 startup ..." command: copy and run it
curl http://127.0.0.1:3000/api/daily    # quick check
```
Useful: `pm2 status`, `pm2 logs rare-answer`, `pm2 restart rare-answer`.

### 5. Configure Nginx
```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/rare-answer
sudo ln -s /etc/nginx/sites-available/rare-answer /etc/nginx/sites-enabled/
sudo rm /etc/nginx/sites-enabled/default
sudo nginx -t            # syntax check
sudo systemctl reload nginx
```
Open `http://<EC2_PUBLIC_IP>/` in a browser.

### 6. Update after code changes
```bash
cd ~/rare-answer && git pull && npm ci --omit=dev && pm2 restart rare-answer
```

---

## Known limitations

- **No login.** A player is identified only by the `playerId` in `localStorage`. Clearing storage, using another browser, or "not you?" lets someone play the day again under a new name. Nicknames are not unique.
- **Single process.** SQLite and the in-memory rate limit are designed for one Node process (`instances: 1` in PM2). The rate-limit counters reset when the server restarts.
- **Midnight edge case.** If a question is started just before midnight and answered after it, the answer is checked against the new day and is rejected.
- **Seeds are estimates.** Shares come from guessed seed values plus real votes. With few players the seeds dominate the percentages.
- **Fixed question bank.** With 16 questions and 5 per day, prompts repeat often. Votes are counted across all days.
- **HTTP only.** The example Nginx config has no HTTPS. "Copy result" then uses a fallback method because the Clipboard API needs a secure context. HTTPS can be added with a domain and `certbot --nginx`.
- The JetBrains Mono font is loaded from Google Fonts. Without internet access the page falls back to the system monospace font.
