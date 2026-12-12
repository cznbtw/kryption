// app.js — front end of Kryption (plain JavaScript, no framework).
// All text that comes from the server or the user is inserted with textContent,
// never with innerHTML, so a nickname like "<script>" is shown as text and never executed.
//
// Two modes share the same game screen:
//   daily    — today's 5 prompts, once per day, counts for the leaderboard
//   practice — 5 random prompts per round, unlimited, no votes and no leaderboard

'use strict';

const ROUND_SIZE = 5;

// ---------- State ----------

const state = {
  playerId: localStorage.getItem('playerId'),
  nickname: localStorage.getItem('nickname'),
  daily: null,            // {date, secondsPerQuestion, questions, nextRoundAt}
  totalQuestions: null,   // size of the question pool (from /api/stats)
  mode: 'daily',          // which round is on the game screen: 'daily' or 'practice'
  // One object per mode. results: questionId -> {answer, status, canonical, tier, percent, points}
  rounds: {
    daily: { questions: [], results: new Map(), total: 0 },
    practice: { questions: [], results: new Map(), total: 0 },
  },
  index: 0,               // position of the current question (0..4)
  deadline: 0,            // performance.now() value when time is over
  timerId: null,
  countdownId: null,
  sending: false,         // a request for this question is on its way
  open: false,            // the current question still accepts answers
  timeUp: false,          // the client timer reached 0
  locked: false,          // too many wrong tries (HTTP 429): wait for the timer
  tries: [],              // last wrong tries of this question, shown as chips
  suggestion: null,       // "did you mean" text currently offered, or null
  lastTyped: '',          // input value when the suggestion was offered
};

// The round that is being played now.
function round() {
  return state.rounds[state.mode];
}

// Squares for "Copy result"; a question without a tier (timeout) becomes ⬛.
const SQUARES = {
  Common: '⬜', Familiar: '🟦', Uncommon: '🟩', Rare: '🟪', Legendary: '🟨',
};

// Short helper for document.getElementById.
const $ = (id) => document.getElementById(id);

// ---------- Talking to the server ----------

// fetch wrapper: sends/receives JSON, throws an Error with .status and .data on HTTP errors.
async function api(url, body) {
  const options = body === undefined
    ? { method: 'GET' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

// ---------- Small helpers ----------

function showScreen(name) {
  FX.stop(); // a background effect never continues on another screen
  for (const id of ['screen-start', 'screen-game', 'screen-end']) {
    $(id).hidden = id !== 'screen-' + name;
  }
}

function showError(element, message) {
  element.textContent = message;
  element.hidden = !message;
}

// 0.07 -> "<0.1%", 12.345 -> "12.3%"
function formatPercent(percent) {
  if (percent < 0.1) return '<0.1%';
  return percent.toFixed(1) + '%';
}

// "Name a Git command" -> "name --git-command" (just decoration for the terminal look)
function toCommand(text) {
  const rest = text.replace(/^name (a|an) /i, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return 'name --' + rest;
}

function tierClass(tier) {
  return tier ? 'tier-' + tier.toLowerCase() : 'tier-none';
}

function saveResult(results, questionId, result, answer) {
  results.set(questionId, { ...result, answer });
}

// "// new prompts are added regularly · 40 in the pool now" on every screen that has it.
function renderNotices() {
  for (const span of document.querySelectorAll('.pool-count')) {
    span.textContent = state.totalQuestions === null ? '…' : state.totalQuestions;
  }
}

// Fill a <table> with leaderboard rows. Rows are built with createElement + textContent.
function renderBoard(table, rows) {
  const tbody = table.tBodies[0];
  tbody.replaceChildren();
  rows.forEach((row, i) => {
    const tr = document.createElement('tr');
    if (row.isMe) tr.className = 'is-me';
    for (const [text, cls] of [[String(i + 1).padStart(2, '0'), 'rank'], [row.nickname, 'name'], [row.total, 'num']]) {
      const td = document.createElement('td');
      td.className = cls;
      td.textContent = text;
      tr.append(td);
    }
    tbody.append(tr);
  });
}

async function loadLeaderboard() {
  const query = state.playerId ? '?playerId=' + encodeURIComponent(state.playerId) : '';
  return api('/api/leaderboard' + query);
}

// ---------- Start screen (menu) ----------

async function init() {
  try {
    state.daily = await api('/api/daily');
    state.rounds.daily.questions = state.daily.questions;
  } catch (err) {
    showError($('start-error'), 'cannot reach the server: ' + err.message);
    return;
  }

  // A saved player: load today's progress to continue where they stopped.
  if (state.playerId) {
    try {
      await loadProgress();
    } catch (err) {
      if (err.status === 404 || err.status === 400) forgetPlayer(); // player no longer exists
      else showError($('start-error'), err.message);
    }
  }

  if (state.playerId) {
    $('nickname').value = state.nickname || '';
    $('nickname').readOnly = true;
    $('not-you').hidden = false;
  }
  // Today's round already finished: show its results directly (as in v1).
  if (dailyDone()) return showDailyEnd();
  await showMenu();
}

// Show the start screen with fresh numbers.
async function showMenu() {
  stopTimer();
  clearInterval(state.countdownId);
  showScreen('start');
  updateDailyButton();
  try {
    const [stats, board] = await Promise.all([api('/api/stats'), loadLeaderboard()]);
    state.totalQuestions = stats.totalQuestions;
    $('stats').textContent = `today: ${stats.players} players · ${stats.answers} answers`;
    renderBoard($('start-board'), board.slice(0, 5));
    $('start-board-empty').hidden = board.length > 0;
  } catch (err) {
    showError($('start-error'), err.message);
  }
  renderNotices();
  $(state.playerId ? 'start-btn' : 'nickname').focus();
}

function dailyDone() {
  return state.rounds.daily.results.size === state.daily.questions.length;
}

// The daily button says what it will do: start, continue or show today's results.
function updateDailyButton() {
  const results = state.rounds.daily.results;
  if (dailyDone()) {
    $('start-btn').textContent = './results.sh';
    $('start-desc').textContent = '// today\'s round is done · see your results';
  } else {
    $('start-btn').textContent = results.size > 0 ? './continue.sh' : './start.sh';
    $('start-desc').textContent = '// daily: today\'s 5 prompts · counts for the leaderboard';
  }
}

async function loadProgress() {
  const progress = await api('/api/progress?playerId=' + encodeURIComponent(state.playerId));
  const daily = state.rounds.daily;
  daily.results.clear();
  for (const play of progress.plays) {
    if (play.answered) saveResult(daily.results, play.questionId, play, play.answer);
  }
  daily.total = progress.total;
}

function forgetPlayer() {
  localStorage.removeItem('playerId');
  localStorage.removeItem('nickname');
  state.playerId = null;
  state.nickname = null;
}

$('not-you-btn').addEventListener('click', () => {
  forgetPlayer();
  location.reload();
});

// Create the player on the first start (the nickname is sent once).
async function ensurePlayer() {
  if (state.playerId) return;
  const player = await api('/api/player', { nickname: $('nickname').value });
  state.playerId = player.playerId;
  state.nickname = player.nickname;
  localStorage.setItem('playerId', player.playerId);
  localStorage.setItem('nickname', player.nickname);
}

// The form has two submit buttons; event.submitter tells which one was pressed
// (Enter in the nickname field counts as the first one, ./start.sh).
$('start-form').addEventListener('submit', async (event) => {
  event.preventDefault(); // do not reload the page
  Sound.unlock(); // first user gesture: browsers allow audio from now on
  if (!state.daily) return;
  const mode = event.submitter && event.submitter.id === 'practice-btn' ? 'practice' : 'daily';
  const buttons = [$('start-btn'), $('practice-btn')];
  buttons.forEach((b) => { b.disabled = true; });
  showError($('start-error'), '');
  try {
    await ensurePlayer();
    if (mode === 'practice') {
      await startPractice();
    } else if (dailyDone()) {
      showDailyEnd();
    } else {
      state.mode = 'daily';
      showScreen('game');
      await nextQuestion();
    }
  } catch (err) {
    showScreen('start');
    showError($('start-error'), err.message);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
});

// ---------- Practice ----------

// Ids already asked in this browser session, so practice questions do not repeat
// until the whole pool has been seen (sessionStorage is cleared when the tab closes).
function practiceSeen() {
  return JSON.parse(sessionStorage.getItem('practiceSeen') || '[]');
}

function rememberPracticeQuestion(id) {
  let seen = practiceSeen();
  if (state.totalQuestions && seen.length >= state.totalQuestions) seen = []; // pool used up
  seen.push(id);
  sessionStorage.setItem('practiceSeen', JSON.stringify(seen));
}

async function startPractice() {
  state.mode = 'practice';
  state.rounds.practice = { questions: [], results: new Map(), total: 0 };
  showScreen('game');
  await nextQuestion();
}

// ---------- Game screen ----------

// Ask the server for the next question of the current round and start its timer.
// Returns null when the round is over.
async function loadNextQuestion() {
  const current = round();
  if (state.mode === 'daily') {
    // Skip questions that are already answered (after a reload).
    const index = current.questions.findIndex((q) => !current.results.has(q.id));
    if (index === -1) return null;
    const question = current.questions[index];
    const start = await api('/api/question/start', { playerId: state.playerId, questionId: question.id });
    return { index, question, secondsLeft: start.secondsLeft, attempts: start.attempts };
  }
  // practice: a new random question each time, avoiding ones already seen
  if (current.results.size >= ROUND_SIZE) return null;
  const question = await api('/api/practice/question', { playerId: state.playerId, exclude: practiceSeen() });
  rememberPracticeQuestion(question.id);
  current.questions.push(question);
  return { index: current.questions.length - 1, question, secondsLeft: question.secondsPerQuestion, attempts: 0 };
}

async function nextQuestion() {
  FX.stop(); // "next" / "finish" ends the effect of the previous answer
  stopTimer();
  $('mode-badge').hidden = state.mode !== 'practice';
  $('feedback').hidden = true;
  $('answer-form').hidden = false;
  $('timer').classList.remove('is-stopped');
  resetRetryArea();
  state.open = false; // opened again below, once the server has started the timer
  const input = $('answer');
  input.value = '';
  setFormEnabled(false);
  renderTimer(state.daily.secondsPerQuestion);

  let next;
  try {
    next = await loadNextQuestion();
  } catch (err) {
    if (state.mode === 'daily' && err.status === 409 && err.data.result) {
      // Already answered in another tab: reload progress from the server and go on.
      await loadProgress();
      return nextQuestion();
    }
    showError($('answer-error'), err.message);
    return;
  }
  if (!next) return showEnd();

  state.index = next.index;
  const { question } = next;
  $('progress-label').textContent = `prompt ${state.index + 1}/${ROUND_SIZE}`;
  $('score-label').textContent = `score: ${round().total}`;
  $('prompt-cmd').textContent = toCommand(question.text);
  $('prompt-text').textContent = question.text;
  $('prompt-ko').textContent = question.ko;
  // Difficulty bars: CSS fills 1, 2 or 3 bars from data-level
  $('difficulty').hidden = !question.difficulty;
  $('difficulty').dataset.level = question.difficulty || '';
  $('difficulty-label').textContent = question.difficulty || '';

  state.open = true;
  setFormEnabled(true);
  showAttempts(next.attempts);
  startTimer(next.secondsLeft);
  input.focus();
}

function currentQuestion() {
  return round().questions[state.index];
}

function setFormEnabled(enabled) {
  $('answer').disabled = !enabled;
  $('answer-btn').disabled = !enabled;
}

// ---------- Timer ----------

function startTimer(secondsLeft) {
  stopTimer();
  lastTickSecond = null; // a new question ticks again in its own last 5 seconds
  state.deadline = performance.now() + secondsLeft * 1000;
  $('timer-live').textContent = `${Math.ceil(secondsLeft)} seconds`;
  const tick = () => {
    const left = Math.max(0, (state.deadline - performance.now()) / 1000);
    renderTimer(left);
    warningTick(left);
    if (left <= 0) {
      stopTimer();
      state.timeUp = true;
      submitAnswer(); // time is over: send whatever is typed (maybe empty)
    }
  };
  tick();
  state.timerId = setInterval(tick, 100);
}

// Quiet tick once per second in the last 5 seconds. The timer loop runs every 100 ms,
// so we remember the last second we ticked for and tick only when it changes.
let lastTickSecond = null;
function warningTick(left) {
  const seconds = Math.ceil(left);
  if (seconds > 5 || seconds < 1 || seconds === lastTickSecond) return;
  lastTickSecond = seconds;
  if (!document.hidden) Sound.tick();
}

function stopTimer() {
  clearInterval(state.timerId);
  state.timerId = null;
}

let lastAnnounced = null;
function renderTimer(left) {
  const total = state.daily.secondsPerQuestion;
  const seconds = Math.ceil(left);
  $('timer-bar').style.width = (left / total) * 100 + '%';
  $('timer-seconds').textContent = seconds;
  const timer = $('timer');
  timer.classList.toggle('is-warning', left < 10 && left >= 5);
  timer.classList.toggle('is-danger', left < 5);
  // Tell screen readers only at 10 and 5 seconds, otherwise it would talk every second.
  if ((seconds === 10 || seconds === 5) && lastAnnounced !== seconds) {
    lastAnnounced = seconds;
    $('timer-live').textContent = `${seconds} seconds left`;
  }
}

// ---------- Answer, retry and "did you mean" ----------

$('answer-form').addEventListener('submit', (event) => {
  event.preventDefault(); // Enter in the input also lands here
  // Enter again on the same text while a suggestion is shown = accept the suggestion.
  if (state.suggestion && $('answer').value === state.lastTyped) {
    submitAnswer(state.suggestion);
  } else {
    submitAnswer();
  }
});

$('suggest-btn').addEventListener('click', () => {
  if (state.suggestion) submitAnswer(state.suggestion);
});

// Typing something new hides the old suggestion.
$('answer').addEventListener('input', () => {
  if (state.suggestion && $('answer').value !== state.lastTyped) showSuggestion(null);
});

// Send one answer. Daily and practice use the same rules, only the URL differs.
async function sendAnswer(question, answer) {
  const body = { playerId: state.playerId, questionId: question.id, answer };
  if (state.mode === 'practice') return api('/api/practice/answer', body);
  try {
    return await api('/api/answer', body);
  } catch (err) {
    if (err.status !== 409 || !err.data.result) throw err;
    return err.data; // already answered before: the server sends the saved result
  }
}

// text = the answer to send; without it the content of the input is sent.
async function submitAnswer(text) {
  if (state.sending || !state.open) return; // one request at a time
  const answer = text !== undefined ? text : $('answer').value;
  // An empty Enter does nothing while time is left (the server would count it as a timeout).
  if (answer.trim() === '' && !state.timeUp) return;

  state.sending = true;
  let retried = false; // true if the server said "retry" (question still open)
  setFormEnabled(false);
  showError($('answer-error'), '');

  const question = currentQuestion();
  try {
    const data = await sendAnswer(question, answer);
    if (data.result.status === 'retry') {
      retried = true;
      showRetry(answer.trim(), data);
    } else {
      // Finished: ok or timeout.
      state.open = false;
      stopTimer();
      const current = round();
      saveResult(current.results, question.id, data.result, answer.trim());
      // Daily: the server sends today's total. Practice: the client adds up the round.
      current.total = state.mode === 'daily' ? data.total : current.total + data.result.points;
      $('score-label').textContent = `score: ${current.total}`;
      showFeedback(data.result, data.top);
    }
  } catch (err) {
    if (err.status === 429) {
      state.locked = true; // too many wrong tries: the timer keeps running, then it is a timeout
      showError($('answer-error'), err.message);
    } else {
      // Network or server problem: let the player try again (the server still checks the time).
      showError($('answer-error'), err.message + ' — press Enter to retry');
    }
  } finally {
    state.sending = false;
    if (state.open) {
      if (state.timeUp && retried) {
        // Time is over and the last text was not recognized: close the question.
        submitAnswer('');
      } else if (!state.locked) {
        setFormEnabled(true);
        $('answer').focus();
        $('answer').select(); // easy to type over the wrong answer
      }
    }
  }
}

function showRetry(typed, data) {
  shake($('answer-field'));
  // A new "did you mean" gets its blip; anything else is a wrong answer (buzz).
  const suggestion = data.result.suggestion;
  if (suggestion && suggestion !== state.suggestion) Sound.suggestion();
  else Sound.wrong();
  const line = $('retry-msg');
  line.textContent = `command not found: ${typed}`;
  line.hidden = false;
  showAttempts(data.attempts);
  if (!data.result.repeat) addTry(typed);
  showSuggestion(data.result.suggestion);
}

// "attempt N" = the number of the try the player is on now.
function showAttempts(attempts) {
  const label = $('attempt-label');
  label.hidden = !attempts;
  label.textContent = `attempt ${attempts + 1}`;
}

// Keep the last 5 wrong tries as small chips: "✗ pusj"
function addTry(typed) {
  state.tries.push(typed);
  if (state.tries.length > 5) state.tries.shift();
  const list = $('tries');
  list.replaceChildren();
  for (const text of state.tries) {
    const li = document.createElement('li');
    li.className = 'try-chip';
    li.textContent = '✗ ' + text;
    list.append(li);
  }
}

function showSuggestion(suggestion) {
  state.suggestion = suggestion;
  state.lastTyped = $('answer').value;
  $('suggest-line').hidden = !suggestion;
  $('suggest-text').textContent = suggestion || '';
}

function resetRetryArea() {
  $('retry-area').hidden = false;
  state.timeUp = false;
  state.locked = false;
  state.tries = [];
  $('tries').replaceChildren();
  $('retry-msg').hidden = true;
  showAttempts(0);
  showSuggestion(null);
  showError($('answer-error'), '');
}

// Restart the CSS shake animation: remove the class, force a layout (offsetWidth), add it again.
function shake(element) {
  element.classList.remove('shake');
  void element.offsetWidth;
  element.classList.add('shake');
}

// ---------- Feedback after a finished question ----------

function showFeedback(result, top) {
  $('answer-form').hidden = true;
  $('retry-area').hidden = true; // wrong tries and the old suggestion are not needed any more
  $('timer').classList.add('is-stopped'); // freeze the timer look while feedback is shown
  const feedback = $('feedback');
  feedback.hidden = false;
  feedback.className = 'feedback ' + tierClass(result.tier);

  const isValid = result.status === 'ok';
  if (isValid) {
    Sound.tier(result.tier);
    FX.play(result.tier); // Rare and Legendary only; other tiers have no background effect
  } else {
    Sound.timeout();
  }
  $('fb-valid').hidden = !isValid;
  $('fb-error').hidden = isValid;
  if (isValid) {
    $('fb-tier').textContent = result.tier;
    $('fb-canonical').textContent = result.canonical;
    $('fb-points').textContent = `+${result.points} pts`;
    $('fb-percent').textContent = `${formatPercent(result.percent)} of players said this`;
    // Scale fill: 0-30 % track, at least a sliver so a Legendary answer is still visible.
    $('fb-scale-fill').style.width = Math.max(Math.min(result.percent / 30, 1) * 100, 1) + '%';
  } else {
    // 'timeout', or 'invalid' from an old v1 database row: both give no points
    $('fb-error').textContent = result.status === 'timeout' ? 'process timed out' : 'no points';
    $('fb-points').textContent = '+0 pts';
    $('fb-percent').textContent = '';
  }

  renderChart(top, result);

  const isLast = state.index === ROUND_SIZE - 1;
  const next = $('next-btn');
  next.textContent = isLast ? 'finish →' : 'next →';
  next.focus();
}

// Horizontal bar chart of the top 5 answers. Bar width is relative to the most popular answer.
function renderChart(top, result) {
  const list = $('fb-chart');
  list.replaceChildren();
  const max = Math.max(...top.map((item) => item.percent), 1);
  for (const item of top) {
    const li = document.createElement('li');
    li.className = 'chart-row';
    if (result.status === 'ok' && item.name === result.canonical) {
      li.classList.add('is-mine', tierClass(result.tier));
    }
    const name = document.createElement('span');
    name.className = 'chart-name';
    name.textContent = item.name;
    const bar = document.createElement('span');
    bar.className = 'chart-bar';
    const fill = document.createElement('span');
    fill.className = 'chart-fill';
    fill.style.width = (item.percent / max) * 100 + '%';
    bar.append(fill);
    const value = document.createElement('span');
    value.className = 'chart-value';
    value.textContent = formatPercent(item.percent);
    li.append(name, bar, value);
    list.append(li);
  }
}

$('next-btn').addEventListener('click', () => nextQuestion());

// ---------- End screen (daily and practice) ----------

function showEnd() {
  if (state.mode === 'practice') showPracticeEnd();
  else showDailyEnd();
}

// Parts that both end screens share: total, squares and the summary list.
function renderEndCommon(current) {
  stopTimer();
  showScreen('end');
  renderNotices();
  $('end-total').textContent = current.total;

  // Row of colored squares, each appears a bit later than the previous one (CSS --i).
  const squares = $('end-squares');
  squares.replaceChildren();
  current.questions.forEach((q, i) => {
    const r = current.results.get(q.id);
    const square = document.createElement('span');
    square.className = 'square ' + tierClass(r && r.tier);
    square.textContent = r ? r.points : 0; // the points, in the tier's weight (see .square in style.css)
    square.style.setProperty('--i', i);
    squares.append(square);
    Sound.blip(r && r.tier, 0.12 + i * 0.12); // same timing as the CSS pop-in of each square
  });
  squares.setAttribute('aria-label', 'Results: ' + current.questions
    .map((q) => (current.results.get(q.id) || {}).tier || 'no points').join(', '));

  // Summary: prompt -> your answer · tier · points
  const summary = $('end-summary');
  summary.replaceChildren();
  for (const q of current.questions) {
    const r = current.results.get(q.id) || { status: 'timeout', points: 0 };
    const li = document.createElement('li');
    li.className = 'summary-row ' + tierClass(r.tier);
    const prompt = document.createElement('span');
    prompt.className = 'summary-prompt';
    prompt.textContent = q.text;
    // One line: your answer | tier name | points (three cells, styled like the start-page table)
    const detail = document.createElement('span');
    detail.className = 'summary-detail';
    const answerCell = document.createElement('span');
    answerCell.className = 'summary-answer';
    answerCell.textContent = r.status === 'ok' ? r.canonical : (r.answer || '—');
    const tierCell = document.createElement('span');
    tierCell.className = 'tier-name';
    tierCell.textContent = r.status === 'ok' ? r.tier : (r.status === 'timeout' ? 'timeout' : 'no points');
    const pointsCell = document.createElement('span');
    pointsCell.className = 'summary-points num';
    pointsCell.textContent = `${r.points} pts`;
    detail.append(answerCell, tierCell, pointsCell);
    li.append(prompt, detail);
    summary.append(li);
  }
}

async function showDailyEnd() {
  state.mode = 'daily';
  renderEndCommon(state.rounds.daily);
  $('end-title-text').textContent = 'round complete';
  $('end-best').hidden = true;
  showDailyOnly(true);
  $('again-btn').textContent = 'play again (practice)';
  startCountdown();
  $('copy-btn').focus();

  try {
    const [board, stats] = await Promise.all([loadLeaderboard(), api('/api/stats')]);
    renderBoard($('end-board'), board);
    state.totalQuestions = stats.totalQuestions;
    renderNotices();
  } catch {
    // leaderboard is optional; ignore network errors here
  }
}

function showPracticeEnd() {
  const current = state.rounds.practice;
  renderEndCommon(current);
  $('end-title-text').textContent = 'practice complete';
  // Best practice round is kept only in this browser.
  const best = Math.max(Number(localStorage.getItem('bestPracticeRound')) || 0, current.total);
  localStorage.setItem('bestPracticeRound', String(best));
  $('end-best').textContent = `best: ${best}`;
  $('end-best').hidden = false;
  showDailyOnly(false); // no copy, no countdown, no leaderboard in practice
  clearInterval(state.countdownId);
  $('again-btn').textContent = 'play another round';
  $('again-btn').focus();
}

// Copy button, countdown and leaderboard exist only on the daily end screen.
function showDailyOnly(visible) {
  for (const element of document.querySelectorAll('#screen-end .daily-only')) element.hidden = !visible;
}

// Both end screens: practice again, or back to the menu.
$('again-btn').addEventListener('click', async () => {
  try {
    await startPractice();
  } catch (err) {
    showError($('answer-error'), err.message);
  }
});
$('menu-btn').addEventListener('click', () => showMenu());

function resultText() {
  const daily = state.rounds.daily;
  const squares = daily.questions
    .map((q) => SQUARES[(daily.results.get(q.id) || {}).tier] || '⬛')
    .join('');
  return `Kryption ${state.daily.date} - ${daily.total} pts\n${squares}`;
}

// navigator.clipboard works only on HTTPS or localhost, and the browser may still refuse it.
// On plain HTTP (e.g. EC2 without a certificate) or after a refusal we fall back to the
// old "select a hidden textarea + execCommand" trick.
async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      return await navigator.clipboard.writeText(text);
    } catch {
      // permission denied: try the fallback below
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('copy failed');
}

$('copy-btn').addEventListener('click', async () => {
  const button = $('copy-btn');
  try {
    await copyText(resultText());
    button.textContent = 'copied!';
  } catch {
    button.textContent = 'copy failed';
  }
  setTimeout(() => { button.textContent = 'Copy result'; }, 2000);
});

function startCountdown() {
  clearInterval(state.countdownId);
  const target = new Date(state.daily.nextRoundAt).getTime();
  const pad = (n) => String(n).padStart(2, '0');
  const tick = () => {
    const left = Math.max(0, Math.floor((target - Date.now()) / 1000));
    const h = Math.floor(left / 3600);
    const m = Math.floor((left % 3600) / 60);
    const s = left % 60;
    $('countdown').textContent = `next round in ${pad(h)}:${pad(m)}:${pad(s)}`;
    if (left === 0) {
      clearInterval(state.countdownId);
      setTimeout(() => location.reload(), 1500); // new questions are ready
    }
  };
  tick();
  state.countdownId = setInterval(tick, 1000);
}

// ---------- Sound toggle (title bar) and UI sounds ----------

// Soft key tick while typing. Modifier keys, shortcuts, Tab/Enter and held-down keys are ignored.
const SILENT_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Tab', 'Enter', 'Escape']);
function onTypingKey(event) {
  if (event.repeat || event.ctrlKey || event.metaKey || SILENT_KEYS.has(event.key)) return;
  Sound.keyTick(event.key === 'Backspace' || event.key === 'Delete' ? 'delete' : 'key');
}
$('answer').addEventListener('keydown', onTypingKey);
$('nickname').addEventListener('keydown', onTypingKey);

// Tiny click for navigation buttons (next/finish, copy, menu buttons).
for (const id of ['start-btn', 'practice-btn', 'next-btn', 'copy-btn', 'again-btn', 'menu-btn', 'not-you-btn']) {
  $(id).addEventListener('click', () => {
    Sound.unlock(); // any click is a user gesture
    Sound.click();
  });
}

function renderSoundButton() {
  const on = !Sound.isMuted();
  $('sound-btn').textContent = on ? 'sound: on' : 'sound: off';
  $('sound-btn').setAttribute('aria-pressed', String(on));
}
$('sound-btn').addEventListener('click', () => {
  Sound.setMuted(!Sound.isMuted());
  renderSoundButton();
  Sound.click(); // only audible when sound was just turned on
});
renderSoundButton();

init();
