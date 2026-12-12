// app.js — front end of Rare Answer (plain JavaScript, no framework).
// All text that comes from the server or the user is inserted with textContent,
// never with innerHTML, so a nickname like "<script>" is shown as text and never executed.

'use strict';

// ---------- State ----------

const state = {
  playerId: localStorage.getItem('playerId'),
  nickname: localStorage.getItem('nickname'),
  daily: null,            // {date, secondsPerQuestion, questions, nextRoundAt}
  results: new Map(),     // questionId -> {answer, status, canonical, tier, percent, points}
  index: 0,               // position of the current question (0..4)
  total: 0,
  deadline: 0,            // performance.now() value when time is over
  timerId: null,
  countdownId: null,
  sending: false,
};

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

function saveResult(questionId, result, answer) {
  state.results.set(questionId, { ...result, answer });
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

// ---------- Start screen ----------

async function init() {
  try {
    const [daily, stats, board] = await Promise.all([
      api('/api/daily'), api('/api/stats'), loadLeaderboard(),
    ]);
    state.daily = daily;
    $('stats').textContent = `today: ${stats.players} players · ${stats.answers} answers`;
    renderBoard($('start-board'), board.slice(0, 5));
    $('start-board-empty').hidden = board.length > 0;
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
    if (state.results.size === state.daily.questions.length) return showEnd();
    $('start-btn').textContent = state.results.size > 0 ? './continue.sh' : './start.sh';
  }
  $(state.playerId ? 'start-btn' : 'nickname').focus();
}

async function loadProgress() {
  const progress = await api('/api/progress?playerId=' + encodeURIComponent(state.playerId));
  state.results.clear();
  for (const play of progress.plays) {
    if (play.answered) saveResult(play.questionId, play, play.answer);
  }
  state.total = progress.total;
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

$('start-form').addEventListener('submit', async (event) => {
  event.preventDefault(); // do not reload the page
  if (!state.daily) return;
  const button = $('start-btn');
  button.disabled = true;
  showError($('start-error'), '');
  try {
    if (!state.playerId) {
      const player = await api('/api/player', { nickname: $('nickname').value });
      state.playerId = player.playerId;
      state.nickname = player.nickname;
      localStorage.setItem('playerId', player.playerId);
      localStorage.setItem('nickname', player.nickname);
    }
    showScreen('game');
    await nextQuestion();
  } catch (err) {
    showScreen('start');
    showError($('start-error'), err.message);
  } finally {
    button.disabled = false;
  }
});

// ---------- Game screen ----------

async function nextQuestion() {
  const questions = state.daily.questions;
  // Skip questions that are already answered (after a reload).
  state.index = questions.findIndex((q) => !state.results.has(q.id));
  if (state.index === -1) return showEnd();

  const question = questions[state.index];
  $('progress-label').textContent = `prompt ${state.index + 1}/${questions.length}`;
  $('score-label').textContent = `score: ${state.total}`;
  $('prompt-cmd').textContent = toCommand(question.text);
  $('prompt-text').textContent = question.text;
  $('prompt-ko').textContent = question.ko;

  $('feedback').hidden = true;
  $('answer-form').hidden = false;
  $('timer').classList.remove('is-stopped');
  showError($('answer-error'), '');
  const input = $('answer');
  input.value = '';
  setFormEnabled(true);
  renderTimer(state.daily.secondsPerQuestion);

  try {
    // The server remembers when we started; on reload it returns the time that is left.
    const start = await api('/api/question/start', { playerId: state.playerId, questionId: question.id });
    startTimer(start.secondsLeft);
    input.focus();
  } catch (err) {
    if (err.status === 409 && err.data.result) {
      // Already answered in another tab: reload progress from the server and go on.
      await loadProgress();
      return nextQuestion();
    }
    showError($('answer-error'), err.message);
  }
}

function setFormEnabled(enabled) {
  $('answer').disabled = !enabled;
  $('answer-btn').disabled = !enabled;
}

// ---------- Timer ----------

function startTimer(secondsLeft) {
  stopTimer();
  state.deadline = performance.now() + secondsLeft * 1000;
  $('timer-live').textContent = `${Math.ceil(secondsLeft)} seconds`;
  const tick = () => {
    const left = Math.max(0, (state.deadline - performance.now()) / 1000);
    renderTimer(left);
    if (left <= 0) {
      stopTimer();
      submitAnswer(); // time is over: send whatever is typed (maybe empty)
    }
  };
  tick();
  state.timerId = setInterval(tick, 100);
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

// ---------- Answer + feedback ----------

$('answer-form').addEventListener('submit', (event) => {
  event.preventDefault(); // Enter in the input also lands here
  submitAnswer();
});

async function submitAnswer() {
  if (state.sending) return; // avoid double submit (Enter + timer at the same moment)
  state.sending = true;
  stopTimer();
  setFormEnabled(false);
  showError($('answer-error'), '');

  const question = state.daily.questions[state.index];
  const answer = $('answer').value;
  try {
    let data;
    try {
      data = await api('/api/answer', { playerId: state.playerId, questionId: question.id, answer });
    } catch (err) {
      if (err.status !== 409 || !err.data.result) throw err;
      data = err.data; // already answered before: the server sends the saved result
    }
    saveResult(question.id, data.result, answer.trim());
    state.total = data.total;
    $('score-label').textContent = `score: ${state.total}`;
    showFeedback(data.result, data.top, answer.trim());
  } catch (err) {
    // Network or server problem: let the player try again (the server still checks the time).
    showError($('answer-error'), err.message + ' — press Enter to retry');
    setFormEnabled(true);
    $('answer').focus();
  } finally {
    state.sending = false;
  }
}

function showFeedback(result, top, typed) {
  $('answer-form').hidden = true;
  $('timer').classList.add('is-stopped'); // freeze the timer look while feedback is shown
  const feedback = $('feedback');
  feedback.hidden = false;
  feedback.className = 'feedback ' + tierClass(result.tier);

  const isValid = result.status === 'ok';
  $('fb-valid').hidden = !isValid;
  $('fb-error').hidden = isValid;
  if (isValid) {
    $('fb-tier').textContent = result.tier;
    $('fb-canonical').textContent = result.canonical;
    $('fb-points').textContent = `+${result.points} pts`;
    $('fb-percent').textContent = `${formatPercent(result.percent)} of players said this`;
  } else {
    $('fb-error').textContent = result.status === 'invalid'
      ? `command not found: ${typed}`
      : 'process timed out';
    $('fb-points').textContent = '+0 pts';
    $('fb-percent').textContent = '';
  }

  renderChart(top, result);

  const isLast = state.index === state.daily.questions.length - 1;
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

// ---------- End screen ----------

async function showEnd() {
  stopTimer();
  showScreen('end');
  const questions = state.daily.questions;
  $('end-total').textContent = state.total;

  // Row of 5 colored squares, each appears a bit later than the previous one (CSS --i).
  const squares = $('end-squares');
  squares.replaceChildren();
  questions.forEach((q, i) => {
    const r = state.results.get(q.id);
    const square = document.createElement('span');
    square.className = 'square ' + tierClass(r && r.tier);
    square.style.setProperty('--i', i);
    squares.append(square);
  });
  squares.setAttribute('aria-label', 'Results: ' + questions
    .map((q) => (state.results.get(q.id) || {}).tier || 'no points').join(', '));

  // Summary: prompt -> your answer · tier · points
  const summary = $('end-summary');
  summary.replaceChildren();
  for (const q of questions) {
    const r = state.results.get(q.id) || { status: 'timeout', points: 0 };
    const li = document.createElement('li');
    li.className = 'summary-row ' + tierClass(r.tier);
    const prompt = document.createElement('span');
    prompt.className = 'summary-prompt';
    prompt.textContent = q.text;
    const detail = document.createElement('span');
    detail.className = 'summary-detail';
    const label = r.status === 'ok' ? r.canonical : (r.answer || '—');
    const tier = r.status === 'ok' ? r.tier : r.status;
    detail.textContent = `→ ${label} · ${tier} · ${r.points} pts`;
    li.append(prompt, detail);
    summary.append(li);
  }

  startCountdown();
  $('copy-btn').focus();

  try {
    renderBoard($('end-board'), await loadLeaderboard());
  } catch {
    // leaderboard is optional; ignore network errors here
  }
}

function resultText() {
  const squares = state.daily.questions
    .map((q) => SQUARES[(state.results.get(q.id) || {}).tier] || '⬛')
    .join('');
  return `Rare Answer ${state.daily.date} · ${state.total} pts\n${squares}`;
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

init();
