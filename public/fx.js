// fx.js — full-screen background effects for Rare and Legendary answers.
// Everything is drawn on one <canvas id="fx-canvas"> behind the game window.
// The canvas has pointer-events: none, so it never blocks clicks.
//
// How it works: FX.play() creates an effect object with arrays of particles and starts
// ONE requestAnimationFrame loop. Every frame the canvas is cleared, particles are moved
// by their speed * dt and drawn again. When the effect time is over, the loop stops
// completely (no frame is requested any more) and the canvas is cleared.

'use strict';

const FX = (() => {
  const MAX_PARTICLES = 300; // performance cap for all particles together
  const canvas = document.getElementById('fx-canvas');
  const g = canvas.getContext('2d');
  let width = 0;
  let height = 0;
  let effect = null;   // the effect playing now, or null
  let frame = null;    // id from requestAnimationFrame, null when the loop is stopped
  let lastTime = 0;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const cssColor = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const rand = (min, max) => min + Math.random() * (max - min);

  // The canvas has CSS size = window size; its pixel size is multiplied by devicePixelRatio
  // (max 2) so it stays sharp on retina screens without drawing too many pixels.
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0); // from now on we draw in CSS pixels
  }
  resize();
  window.addEventListener('resize', resize);

  // Opacity of the whole effect: fade in, hold, fade out.
  function envelope(t, duration, fadeIn, fadeOut) {
    if (t < fadeIn) return t / fadeIn;
    if (t > duration - fadeOut) return Math.max(0, (duration - t) / fadeOut);
    return 1;
  }

  // A soft glowing dot: a big faint circle and a small bright one (cheaper than shadowBlur).
  function glowDot(x, y, r, color, alpha) {
    g.fillStyle = color;
    g.globalAlpha = alpha * 0.18;
    g.beginPath(); g.arc(x, y, r * 4, 0, Math.PI * 2); g.fill();
    g.globalAlpha = alpha;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }

  // ---------- Rare: aurora waves + fireflies, 2.5 s ----------

  function rare() {
    const purple = cssColor('--tier-rare') || '#bc8cff';
    const blue = cssColor('--tier-familiar') || '#58a6ff';
    const flies = [];
    for (let i = 0; i < 40; i++) {
      flies.push({
        x: rand(0, width), y: rand(height * 0.6, height + 40),
        vy: rand(-70, -25),                     // px per second, upward
        r: rand(1.2, 2.6), phase: rand(0, 6.28), color: Math.random() < 0.6 ? purple : blue,
      });
    }
    return {
      duration: 2.5,
      count: flies.length,
      draw(t, dt) {
        const alpha = envelope(t, 2.5, 0.4, 0.8);
        g.globalCompositeOperation = 'lighter'; // overlapping light adds up, like real light
        // Three slow waves that rise from the bottom of the screen.
        [purple, blue, purple].forEach((color, k) => {
          const base = height - 60 - k * 70 - t * 40;          // slowly drifting up
          const grad = g.createLinearGradient(0, base - 60, 0, base + 220);
          grad.addColorStop(0, 'transparent');
          grad.addColorStop(0.3, color);
          grad.addColorStop(1, 'transparent');
          g.fillStyle = grad;
          g.globalAlpha = alpha * 0.22;
          g.beginPath();
          g.moveTo(0, height);
          for (let x = 0; x <= width + 40; x += 40) {
            g.lineTo(x, base + Math.sin(x / 180 + t * 1.2 + k * 2) * 30);
          }
          g.lineTo(width, height);
          g.closePath();
          g.fill();
        });
        for (const f of flies) {
          f.y += f.vy * dt;
          const x = f.x + Math.sin(t * 2 + f.phase) * 12;   // small side-to-side drift
          const twinkle = 0.6 + 0.4 * Math.sin(t * 6 + f.phase);
          glowDot(x, f.y, f.r, f.color, alpha * twinkle);
        }
      },
    };
  }

  // ---------- Legendary: flash, fireworks and confetti, 3.5 s ----------

  function legendary() {
    const gold = cssColor('--tier-legendary') || '#e3b341';
    const sparkColors = [gold, '#ffb347', '#ffffff', '#ffd76a'];
    const confettiColors = [gold, '#ffd76a', '#f0a830', '#fff2c4'];
    const sparks = [];
    const confetti = [];
    // Bursts start at these times (seconds); points are random in the upper half.
    const bursts = [0.15, 0.7, 1.25].map((at) => ({ at, done: false }));
    let confettiTimer = 0;

    // Bursts go into the free space left or right of the game window, so they are not
    // hidden behind it. On narrow screens (no free space) anywhere in the upper half.
    function burstX() {
      const box = document.querySelector('.window').getBoundingClientRect();
      const sides = [];
      if (box.left > 100) sides.push([20, box.left - 20]);
      if (width - box.right > 100) sides.push([box.right + 20, width - 20]);
      if (!sides.length) return rand(width * 0.15, width * 0.85);
      const [min, max] = sides[Math.floor(rand(0, sides.length))];
      return rand(min, max);
    }

    function burst() {
      const cx = burstX();
      const cy = rand(height * 0.1, height * 0.45);
      for (let i = 0; i < 60 && total() < MAX_PARTICLES; i++) {
        const angle = rand(0, Math.PI * 2);
        const speed = rand(90, 300);
        sparks.push({
          x: cx, y: cy, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
          life: rand(1, 1.6), age: 0, color: sparkColors[i % sparkColors.length],
        });
      }
    }
    const total = () => sparks.length + confetti.length;

    return {
      duration: 3.5,
      get count() { return total(); },
      draw(t, dt) {
        // 1. golden flash of the whole screen: opacity 0 -> 0.25 -> 0 in 300 ms
        if (t < 0.3) {
          g.globalCompositeOperation = 'source-over';
          g.globalAlpha = 0.25 * (1 - Math.abs(t - 0.15) / 0.15);
          g.fillStyle = gold;
          g.fillRect(0, 0, width, height);
        }
        const fade = envelope(t, 3.5, 0.01, 0.6);

        // 2. fireworks: sparks fly out, gravity pulls them down, they fade with age
        for (const b of bursts) if (!b.done && t >= b.at) { b.done = true; burst(); }
        g.globalCompositeOperation = 'lighter';
        g.lineCap = 'round';
        for (const s of sparks) {
          s.age += dt;
          s.vy += 260 * dt;           // gravity, px/s²
          s.vx *= 1 - 0.9 * dt;       // air drag
          s.vy *= 1 - 0.9 * dt;
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          const a = Math.max(0, 1 - s.age / s.life) * fade;
          if (a <= 0) continue;
          // the trail: a short line pointing back along the movement
          g.strokeStyle = s.color;
          g.globalAlpha = a;
          g.lineWidth = 2.5;
          g.beginPath();
          g.moveTo(s.x - s.vx * 0.06, s.y - s.vy * 0.06);
          g.lineTo(s.x, s.y);
          g.stroke();
          glowDot(s.x, s.y, 1.6, s.color, a); // bright head of the spark
        }
        // remove dead sparks so the array does not grow
        for (let i = sparks.length - 1; i >= 0; i--) if (sparks[i].age > sparks[i].life) sparks.splice(i, 1);

        // 3. confetti: small rotating rectangles falling from the top during the first ~2 s
        confettiTimer += dt;
        while (t < 2.2 && confettiTimer > 0.03 && total() < MAX_PARTICLES) {
          confettiTimer -= 0.03;
          confetti.push({
            x: rand(0, width), y: -10, vy: rand(90, 170), sway: rand(0, 6.28),
            angle: rand(0, 6.28), spin: rand(-6, 6), w: rand(5, 8), h: rand(9, 13),
            color: confettiColors[Math.floor(rand(0, confettiColors.length))],
          });
        }
        g.globalCompositeOperation = 'source-over';
        for (const c of confetti) {
          c.y += c.vy * dt;
          c.angle += c.spin * dt;
          const x = c.x + Math.sin(t * 3 + c.sway) * 18;
          g.save();
          g.translate(x, c.y);
          g.rotate(c.angle);
          g.globalAlpha = fade * 0.9;
          g.fillStyle = c.color;
          // scaleY by cos(angle) makes it look like the piece flips in 3D
          g.fillRect(-c.w / 2, (-c.h / 2) * Math.cos(c.angle * 2), c.w, c.h * Math.cos(c.angle * 2));
          g.restore();
        }
        for (let i = confetti.length - 1; i >= 0; i--) if (confetti[i].y > height + 20) confetti.splice(i, 1);
      },
    };
  }

  const EFFECTS = { Rare: rare, Legendary: legendary };

  // One animation frame. dt is capped at 50 ms: when the tab is hidden the browser stops
  // calling requestAnimationFrame, so the effect simply pauses and continues later
  // instead of jumping ahead.
  function loop(now) {
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    effect.t += dt;
    g.clearRect(0, 0, width, height);
    if (effect.t >= effect.duration) {
      stop();
      return;
    }
    effect.draw(effect.t, dt);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    frame = requestAnimationFrame(loop);
  }

  function play(tierName) {
    const make = EFFECTS[tierName];
    if (!make || reducedMotion.matches) return; // other tiers and reduced motion: no canvas effect
    stop(); // only one effect at a time
    effect = make();
    effect.t = 0;
    document.body.classList.add('fx-' + tierName.toLowerCase()); // CSS can react (badge glow)
    lastTime = performance.now();
    frame = requestAnimationFrame(loop);
  }

  // Stop the loop, forget all particles and clear the canvas.
  function stop() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    effect = null;
    document.body.classList.remove('fx-rare', 'fx-legendary');
    g.clearRect(0, 0, width, height);
  }

  return {
    play,
    stop,
    isRunning: () => frame !== null,               // used by the tests
    particleCount: () => (effect ? effect.count : 0), // used by the tests
  };
})();
