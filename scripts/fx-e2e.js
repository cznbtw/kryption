// fx-e2e.js — browser test for sounds and background effects (Playwright, headless Chromium).
// Run: npm run test:e2e
// It starts its own server on a temporary database, plays a practice round with answers
// of different rarity, saves screenshots of the Rare and Legendary effects to
// docs/screenshots/ and checks that the effect loop really stops afterwards.

'use strict';

const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const PORT = 3199;
const URL = `http://localhost:${PORT}`;
const SHOTS = path.join(ROOT, 'docs', 'screenshots');

// Prompt text -> answers by rarity. Practice adds no votes, so the share is seed / sum(seeds).
const answersByPrompt = {};
for (const q of JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'questions.json'), 'utf8'))) {
  const sum = q.answers.reduce((s, a) => s + a.seed, 0);
  const share = (a) => (a.seed / sum) * 100;
  const sorted = [...q.answers].sort((a, b) => a.seed - b.seed);
  const rare = q.answers.filter((a) => share(a) >= 1 && share(a) < 4)
    .sort((a, b) => Math.abs(share(a) - 2.5) - Math.abs(share(b) - 2.5))[0];
  answersByPrompt[q.text] = {
    popular: sorted[sorted.length - 1].name,
    legendary: sorted[0].name, // smallest seed: share below 1 %
    rare: rare && rare.name,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, fn) {
  return Promise.resolve().then(fn).then(
    () => results.push(['ok  ', name]),
    (err) => { results.push(['FAIL', name + ' — ' + err.message]); },
  );
}

function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kryption-fx-'));
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DB_PATH: path.join(dir, 'test.db') },
  });
  return new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(server); });
    server.on('exit', (code) => reject(new Error('server exited ' + code)));
  });
}

// Runs in the page before any page script: counts AudioContexts and requestAnimationFrame calls.
function instrument() {
  window.__audioContexts = 0;
  const Real = window.AudioContext;
  if (Real) {
    window.AudioContext = class extends Real {
      constructor(...args) { super(...args); window.__audioContexts++; }
    };
  }
  window.__rafCalls = 0;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => { window.__rafCalls++; return raf(cb); };
}

// Wrap every Sound function so the test can see which sounds were asked for.
async function spyOnSound(page) {
  await page.evaluate(() => {
    window.__sounds = [];
    for (const name of ['keyTick', 'suggestion', 'wrong', 'tier', 'timeout', 'tick', 'click', 'blip']) {
      const real = Sound[name];
      Sound[name] = (...args) => { window.__sounds.push(name + (args[0] ? ':' + args[0] : '')); return real(...args); };
    }
  });
}
const takeSounds = (page) => page.evaluate(() => window.__sounds.splice(0));

async function currentAnswers(page) {
  const text = await page.textContent('#prompt-text');
  return answersByPrompt[text];
}

async function answer(page, text) {
  await page.fill('#answer', '');
  await page.keyboard.type(text, { delay: 40 }); // real key presses -> keydown -> key ticks
  await page.keyboard.press('Enter');
}

// Number of non-transparent pixels on the effect canvas.
const litPixels = (page) => page.evaluate(() => {
  const c = document.getElementById('fx-canvas');
  const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let lit = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]) lit++;
  return lit;
});

// Frames per second over `ms` milliseconds (measured with requestAnimationFrame).
const fps = (page, ms) => page.evaluate((ms) => new Promise((resolve) => {
  let frames = 0;
  const start = performance.now();
  const step = (t) => {
    frames++;
    if (t - start < ms) requestAnimationFrame(step);
    else resolve(Math.round((frames * 1000) / (t - start)));
  };
  requestAnimationFrame(step);
}), ms);

async function main() {
  const server = await startServer();
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    // ---------- Main round ----------
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(instrument);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text()); });

    await page.goto(URL);
    await spyOnSound(page);
    await check('no AudioContext before the first user gesture', async () => {
      assert.equal(await page.evaluate(() => window.__audioContexts), 0);
    });

    await page.click('#nickname');
    await page.keyboard.type('fxbot', { delay: 50 });
    await page.keyboard.press('Backspace');
    await check('typing ticks: one per key, Backspace = delete tick', async () => {
      const s = await takeSounds(page);
      assert.equal(s.filter((x) => x === 'keyTick:key').length, 5, s.join(' '));
      assert.equal(s.filter((x) => x === 'keyTick:delete').length, 1, s.join(' '));
    });

    await page.click('#practice-btn');
    await page.waitForSelector('#answer:not([disabled])');
    await check('AudioContext created after the click, exactly one', async () => {
      assert.equal(await page.evaluate(() => window.__audioContexts), 1);
    });
    await takeSounds(page);

    // Q1: wrong answer, then the popular one
    let a = await currentAnswers(page);
    await answer(page, 'zzqqxx');
    await page.waitForSelector('#retry-msg:not([hidden])');
    await check('wrong answer -> Sound.wrong()', async () => {
      assert.ok((await takeSounds(page)).includes('wrong'));
    });
    await answer(page, a.popular);
    await page.waitForSelector('#feedback:not([hidden])');
    await check('popular answer -> tier sound, no background effect', async () => {
      const tier = await page.textContent('#fb-tier');
      assert.ok((await takeSounds(page)).includes('tier:' + tier));
      assert.ok(['Common', 'Familiar', 'Uncommon'].includes(tier), tier);
      assert.equal(await page.evaluate(() => FX.isRunning()), false);
    });

    // Q2: a Rare answer (if this prompt has none, the Legendary one)
    await page.click('#next-btn');
    await page.waitForSelector('#answer:not([disabled])');
    a = await currentAnswers(page);
    await answer(page, a.rare || a.legendary);
    await page.waitForSelector('#feedback:not([hidden])');
    const tier2 = await page.textContent('#fb-tier');
    await sleep(1100);
    await page.screenshot({ path: path.join(SHOTS, 'fx_rare.png') });
    await check(`Rare effect runs (tier was ${tier2})`, async () => {
      assert.equal(tier2, 'Rare');
      assert.equal(await page.evaluate(() => FX.isRunning()), true);
      assert.ok((await litPixels(page)) > 1000);
    });
    await page.waitForFunction(() => !FX.isRunning(), null, { timeout: 4000 }).catch(() => {});
    await check('Rare effect ends by itself: loop stopped, canvas cleared', async () => {
      assert.equal(await page.evaluate(() => FX.isRunning()), false);
      assert.equal(await litPixels(page), 0);
    });

    // Q3: Legendary
    await page.click('#next-btn');
    await page.waitForSelector('#answer:not([disabled])');
    a = await currentAnswers(page);
    await answer(page, a.legendary);
    await page.waitForSelector('#feedback:not([hidden])');
    await check('Legendary answer -> Legendary sound and effect, badge pulses', async () => {
      assert.equal(await page.textContent('#fb-tier'), 'Legendary');
      assert.ok((await takeSounds(page)).includes('tier:Legendary'));
      assert.equal(await page.evaluate(() => FX.isRunning()), true);
      assert.ok((await page.$eval('#fb-tier', (el) => getComputedStyle(el).animationName)).includes('legendary-pulse'));
    });
    let fpsDuring = 0;
    await check('frame rate during the Legendary effect', async () => {
      fpsDuring = await fps(page, 600);
      assert.ok(fpsDuring >= 45, fpsDuring + ' fps');
    });
    await page.screenshot({ path: path.join(SHOTS, 'fx_legendary.png') });
    await check('particle cap (<= 300)', async () => {
      assert.ok((await page.evaluate(() => FX.particleCount())) <= 300);
    });
    await page.waitForFunction(() => !FX.isRunning(), null, { timeout: 5000 }).catch(() => {});
    await check('Legendary effect ends: loop stopped, canvas cleared, no class on body', async () => {
      assert.equal(await page.evaluate(() => FX.isRunning()), false);
      assert.equal(await litPixels(page), 0);
      assert.equal(await page.evaluate(() => document.body.className), '');
    });
    await check('no requestAnimationFrame calls while idle', async () => {
      const before = await page.evaluate(() => window.__rafCalls);
      await sleep(1000);
      assert.equal(await page.evaluate(() => window.__rafCalls), before);
    });
    let fpsIdle = 0;
    await check('idle frame rate (reference)', async () => { fpsIdle = await fps(page, 600); });

    // "next" during an effect stops it at once; the canvas never blocks clicks
    await page.evaluate(() => FX.play('Legendary'));
    await check('canvas does not block clicks and "next" stops a running effect', async () => {
      await page.click('#next-btn', { timeout: 2000 }); // fails if something covers the button
      assert.equal(await page.evaluate(() => FX.isRunning()), false);
      assert.equal(await litPixels(page), 0);
    });

    // Q4 + Q5: popular answers, then the end screen
    await page.waitForSelector('#answer:not([disabled])');
    await answer(page, (await currentAnswers(page)).popular);
    await page.waitForSelector('#feedback:not([hidden])');
    await page.click('#next-btn');
    await page.waitForSelector('#answer:not([disabled])');
    await answer(page, (await currentAnswers(page)).popular);
    await page.waitForSelector('#feedback:not([hidden])');
    await takeSounds(page);
    await page.click('#next-btn'); // "finish"
    await page.waitForSelector('#screen-end:not([hidden])');
    await check('end screen: click + one blip per square', async () => {
      const s = await takeSounds(page);
      assert.ok(s.includes('click'));
      assert.equal(s.filter((x) => x.startsWith('blip')).length, 5, s.join(' '));
    });

    await check('tier sounds get richer: oscillators per tier', async () => {
      const counts = await page.evaluate(() => {
        let n = 0;
        const real = AudioContext.prototype.createOscillator;
        AudioContext.prototype.createOscillator = function () { n++; return real.call(this); };
        const out = {};
        for (const t of ['Common', 'Familiar', 'Uncommon', 'Rare', 'Legendary']) {
          const before = n;
          Sound.tier(t);
          out[t] = n - before;
        }
        return out;
      });
      const list = Object.values(counts);
      assert.ok(list.every((v, i) => i === 0 || v > list[i - 1]), JSON.stringify(counts));
      results.push(['info', 'oscillators per tier ' + JSON.stringify(counts)]);
    });

    // Mute persists after reload, and a muted game creates no AudioContext at all
    await page.click('#sound-btn');
    await page.reload();
    await check('mute persists after reload', async () => {
      assert.equal(await page.textContent('#sound-btn'), 'sound: off');
      assert.equal(await page.getAttribute('#sound-btn', 'aria-pressed'), 'false');
    });
    await page.click('#practice-btn');
    await page.waitForSelector('#answer:not([disabled])');
    await check('muted: no AudioContext is created', async () => {
      assert.equal(await page.evaluate(() => window.__audioContexts), 0);
    });
    await check('no console errors in the main round', async () => {
      assert.deepEqual(errors, []);
    });
    results.push(['info', `fps during Legendary: ${fpsDuring}, idle: ${fpsIdle}`]);
    await context.close();

    // ---------- Browser without Web Audio ----------
    const noAudio = await browser.newContext();
    await noAudio.addInitScript(() => { delete window.AudioContext; delete window.webkitAudioContext; });
    const p2 = await noAudio.newPage();
    const errors2 = [];
    p2.on('pageerror', (e) => errors2.push(e.message));
    await p2.goto(URL);
    await p2.fill('#nickname', 'noaudio');
    await p2.click('#practice-btn');
    await p2.waitForSelector('#answer:not([disabled])');
    await answer(p2, 'zzqqxx');
    await p2.waitForSelector('#retry-msg:not([hidden])');
    await answer(p2, answersByPrompt[await p2.textContent('#prompt-text')].legendary);
    await p2.waitForSelector('#feedback:not([hidden])');
    await check('no AudioContext in the browser: game works, no errors', async () => {
      assert.deepEqual(errors2, []);
    });
    await noAudio.close();

    // ---------- Reduced motion ----------
    const calm = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
    const p3 = await calm.newPage();
    await p3.goto(URL);
    await p3.fill('#nickname', 'calm');
    await p3.click('#practice-btn');
    await p3.waitForSelector('#answer:not([disabled])');
    await answer(p3, answersByPrompt[await p3.textContent('#prompt-text')].legendary);
    await p3.waitForSelector('#feedback:not([hidden])');
    await sleep(300);
    await p3.screenshot({ path: path.join(SHOTS, 'fx_reduced_motion.png') });
    await check('reduced motion: no canvas effect, static glow, no pulse', async () => {
      assert.equal(await p3.evaluate(() => FX.isRunning()), false);
      assert.equal(await litPixels(p3), 0);
      const style = await p3.$eval('#fb-tier', (el) => {
        const s = getComputedStyle(el);
        return { animation: s.animationName, glow: s.filter };
      });
      assert.equal(style.animation, 'none');
      assert.ok(style.glow.includes('drop-shadow'), style.glow);
    });
    await calm.close();
  } finally {
    await browser.close();
    server.kill();
  }

  for (const [status, name] of results) console.log(status, name);
  const failed = results.filter(([s]) => s === 'FAIL').length;
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
