// screenshots.js — saves README screenshots and checks fonts, requests and focus (Playwright).
// Run: npm run screenshots
// It starts its own server on a temporary database, plays practice rounds at 1280 px and 360 px
// and writes docs/screenshots/kryption_<screen>[_mobile].png:
// start, question, feedback_common, feedback_rare, feedback_legendary, end.

'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const PORT = 3198;
const URL = `http://localhost:${PORT}`;
const SHOTS = path.join(ROOT, 'docs', 'screenshots');

// Prompt text -> one answer per wanted tier (practice adds no votes, so the tier comes from the seeds).
const game = require('../game');
const answersByPrompt = {};
for (const id of game.allQuestionIds()) {
  const q = game.getQuestion(id);
  const pick = (tier) => (q.answers.find((a) => game.rate(q, new Map(), a.name).tier === tier) || {}).name;
  answersByPrompt[q.text] = { common: pick('Common'), rare: pick('Rare'), legendary: pick('Legendary'), any: q.answers[0].name };
}

function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kryption-shots-'));
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DB_PATH: path.join(dir, 'shots.db') },
  });
  return new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(server); });
    server.on('exit', (code) => reject(new Error('server exited ' + code)));
  });
}

async function shoot(page, name, mobile) {
  await page.screenshot({ path: path.join(SHOTS, `kryption_${name}${mobile ? '_mobile' : ''}.png`), fullPage: true });
}

async function run(browser, width) {
  const mobile = width < 500;
  const page = await browser.newPage({ viewport: { width, height: mobile ? 780 : 860 } });
  const report = { width, external: [], errors: [] };
  page.on('request', (r) => { if (!r.url().startsWith(URL)) report.external.push(r.url()); });
  page.on('pageerror', (e) => report.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') report.errors.push(m.text()); });

  await page.goto(URL);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => Sound.setMuted(true));
  report.fonts = await page.evaluate(() => ({
    display: document.fonts.check('900 40px Unbounded'),
    mono: document.fonts.check('400 13px "Martian Mono"'),
    hangul: document.fonts.check('400 13px "Kryption Hangul"', '문제'),
  }));
  await shoot(page, 'start', mobile);

  // Keyboard: Tab order on the start screen and a visible focus ring on each stop.
  await page.click('body', { position: { x: 2, y: 2 } });
  report.tabOrder = [];
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab');
    report.tabOrder.push(await page.evaluate(() => {
      const el = document.activeElement;
      const style = getComputedStyle(el.closest('.field') || el);
      const ring = style.outlineStyle !== 'none' || style.boxShadow !== 'none';
      return (el.id || el.tagName.toLowerCase()) + (ring ? '' : ' (NO RING)');
    }));
  }

  await page.fill('#nickname', '민지');
  await page.click('#practice-btn');
  const wanted = ['common', 'rare', 'legendary'];
  let questionShot = false;
  for (let round = 0; round < 6 && wanted.length; round++) {
    for (let i = 0; i < 5; i++) {
      await page.waitForSelector('#answer:not([disabled])');
      const answers = answersByPrompt[await page.textContent('#prompt-text')];
      if (!questionShot) {
        await page.fill('#answer', answers.any.toLowerCase());
        await shoot(page, 'question', mobile);
        questionShot = true;
      }
      const tier = wanted.find((t) => answers[t]);
      await page.fill('#answer', tier ? answers[tier] : answers.any);
      await page.keyboard.press('Enter');
      await page.waitForSelector('#feedback:not([hidden])');
      if (tier) {
        await page.waitForFunction(() => !FX.isRunning(), null, { timeout: 8000 });
        await page.waitForTimeout(400); // chart bars finish growing
        await shoot(page, 'feedback_' + tier, mobile);
        wanted.splice(wanted.indexOf(tier), 1);
      }
      await page.click('#next-btn');
    }
    await page.waitForSelector('#screen-end:not([hidden])');
    if (round === 0) {
      await page.waitForTimeout(1200); // squares pop in one after another
      await shoot(page, 'end', mobile);
    }
    if (wanted.length) await page.click('#again-btn');
  }
  report.missing = wanted;
  report.overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  await page.close();
  return report;
}

async function main() {
  const server = await startServer();
  const browser = await chromium.launch();
  try {
    for (const width of [1280, 360]) console.log(JSON.stringify(await run(browser, width)));
  } finally {
    await browser.close();
    server.kill();
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
