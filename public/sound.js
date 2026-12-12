// sound.js — every sound of the game is generated here with the Web Audio API.
// No audio files: each sound is a few oscillators (sine, triangle, square, sawtooth)
// or a short noise burst, shaped by a gain "envelope" (fast fade in, fade out),
// so there are no clicks and nothing to download or license.
//
// Browsers block audio until the user clicks or types, so the AudioContext is
// created only in unlock() (called from a click/keydown). Every function fails
// silently: if Web Audio is missing or blocked, the game simply has no sound.

'use strict';

const Sound = (() => {
  const MUTE_KEY = 'soundMuted';   // localStorage: '1' = muted, default is sound on
  const MASTER_VOLUME = 0.25;

  let ctx = null;        // the one shared AudioContext
  let master = null;     // master GainNode, everything goes through it
  let unlocked = false;  // true after the first user gesture
  let muted = localStorage.getItem(MUTE_KEY) === '1';
  let lastKeyTick = 0;   // time of the last typing tick (ms), for throttling
  let tierBus = null;    // output of the tier/timeout sound playing now
  let noise = null;      // 50 ms of white noise, made once, reused for key ticks

  // Create or resume the AudioContext. Must run inside a user gesture handler.
  function unlock() {
    unlocked = true;
    if (muted) return; // muted: do not create anything
    try {
      if (!ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return; // very old browser: no sound
        ctx = new AudioCtx();
        master = ctx.createGain();
        master.gain.value = MASTER_VOLUME;
        master.connect(ctx.destination);
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch {
      ctx = null; // audio not allowed: stay silent
    }
  }

  // Returns true if a sound may be played right now.
  function ready() {
    return unlocked && !muted && ctx !== null && ctx.state === 'running';
  }

  // Run a sound function only when audio is ready; never let an error reach the game.
  function play(fn) {
    return (...args) => {
      if (!ready()) return;
      try { fn(...args); } catch { /* ignore audio errors */ }
    };
  }

  // One oscillator note with an envelope.
  // start = seconds from now, dur = length in seconds, vol = peak volume (before master).
  // endFreq (optional) slides the pitch during the note.
  function note(out, { freq, type = 'sine', start = 0, dur = 0.15, vol = 0.5, attack = 0.005, endFreq }) {
    const t = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    // Exponential ramps cannot start or end at 0, so we use 0.0001 (silent enough).
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(vol, t + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(env).connect(out);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  // The "chime" instrument used by all tier sounds: a sine plus a quiet triangle one octave up.
  function chime(out, freq, start, dur, vol) {
    note(out, { freq, type: 'sine', start, dur, vol, attack: 0.01 });
    note(out, { freq: freq * 2, type: 'triangle', start, dur: dur * 0.7, vol: vol * 0.2, attack: 0.01 });
  }

  // A new output for a tier/timeout sound. The previous one fades out in ~50 ms,
  // so two big sounds never play on top of each other.
  // echo = {time, feedback, wet}: a delayed, quieter copy (feedback < 1, so it always dies out).
  function newBus(seconds, echo) {
    const now = ctx.currentTime;
    if (tierBus) {
      tierBus.gain.cancelScheduledValues(now);
      tierBus.gain.setTargetAtTime(0, now, 0.015);
    }
    const bus = ctx.createGain();
    bus.connect(master);
    const input = ctx.createGain(); // notes are connected here
    input.connect(bus);
    let delay = null;
    if (echo) {
      delay = ctx.createDelay(1);
      const back = ctx.createGain();
      const wet = ctx.createGain();
      delay.delayTime.value = echo.time;
      back.gain.value = Math.min(echo.feedback, 0.6); // safety cap: no runaway echo
      wet.gain.value = echo.wet;
      input.connect(delay);
      delay.connect(back).connect(delay); // the feedback loop
      delay.connect(wet).connect(bus);
    }
    tierBus = bus;
    // Disconnect everything after the sound and its echo tail are over.
    setTimeout(() => {
      input.disconnect();
      if (delay) delay.disconnect();
      bus.disconnect();
      if (tierBus === bus) tierBus = null;
    }, (seconds + 2) * 1000);
    return input;
  }

  // ---------- Small UI sounds ----------

  // Typing: a 25 ms burst of noise through a band-pass filter = soft "mechanical key".
  // kind 'delete' sounds a bit lower. At most one tick per 35 ms.
  const keyTick = (kind) => {
    if (!unlocked) unlock(); // a keydown is a user gesture, so audio may start here
    const now = performance.now();
    if (now - lastKeyTick < 35) return;
    lastKeyTick = now;
    play(() => {
      if (!noise) {
        noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.05), ctx.sampleRate);
        const data = noise.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      }
      const t = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      const variation = 1 + (Math.random() * 0.16 - 0.08); // ±8 % so it does not sound robotic
      filter.frequency.value = (kind === 'delete' ? 1300 : 2200) * variation;
      filter.Q.value = 3;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(0.6, t + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.025);
      src.connect(filter).connect(env).connect(master);
      src.start(t);
      src.stop(t + 0.03);
    })();
  };

  // Timer warning: higher and shorter than the typing tick.
  const tick = play(() => {
    note(master, { freq: 2600, type: 'square', dur: 0.018, vol: 0.12, attack: 0.002 });
  });

  // Button click: a tiny triangle "tock" with a quick pitch drop.
  const click = play(() => {
    note(master, { freq: 1200, endFreq: 600, type: 'triangle', dur: 0.03, vol: 0.3, attack: 0.002 });
  });

  // "did you mean ...": soft rising two-note blip.
  const suggestion = play(() => {
    note(master, { freq: 660, type: 'triangle', dur: 0.06, vol: 0.35, attack: 0.005 });
    note(master, { freq: 880, type: 'triangle', start: 0.06, dur: 0.06, vol: 0.35, attack: 0.005 });
  });

  // Wrong answer: short low buzz.
  const wrong = play(() => {
    note(master, { freq: 140, type: 'sawtooth', dur: 0.15, vol: 0.3, attack: 0.005 });
  });

  // Time is over: two descending "sad" notes.
  const timeout = play(() => {
    const out = newBus(0.3);
    note(out, { freq: 330, type: 'triangle', dur: 0.15, vol: 0.4, attack: 0.01 });
    note(out, { freq: 220, endFreq: 200, type: 'triangle', start: 0.15, dur: 0.15, vol: 0.4, attack: 0.01 });
  });

  // ---------- Tier sounds: the rarer the answer, the longer, higher and richer ----------

  // Note frequencies (Hz): E4, G4, C5, E5, G5, C6 ...
  const N = { C3: 131, E4: 330, G4: 392, C5: 523, E5: 659, G5: 784, C6: 1047, E6: 1319, G6: 1568, C7: 2093, E7: 2637, G7: 3136, C8: 4186 };

  const TIERS = {
    // 1 note, low and short
    Common(out) { chime(out, N.E4, 0, 0.15, 0.4); },
    // 2 notes, rising
    Familiar(out) {
      chime(out, N.G4, 0, 0.14, 0.4);
      chime(out, N.C5, 0.11, 0.3, 0.45);
    },
    // 3-note major arpeggio
    Uncommon(out) {
      [N.C5, N.E5, N.G5].forEach((f, i) => chime(out, f, i * 0.09, i === 2 ? 0.45 : 0.18, 0.4));
    },
    // 4 notes, ending an octave higher, + shimmering overtone; this bus has an echo
    Rare(out) {
      [N.C5, N.E5, N.G5, N.C6].forEach((f, i) => chime(out, f, i * 0.08, i === 3 ? 0.6 : 0.2, 0.4));
      shimmer(out, N.C7, 0.24, 0.7, 0.06);
    },
    // Fanfare: pickup note, full chord + sub-bass, sparkling high run, long echo tail
    Legendary(out) {
      chime(out, N.G4, 0, 0.12, 0.35);                               // "ta-..."
      [N.C5, N.E5, N.G5].forEach((f) => chime(out, f, 0.13, 1.3, 0.28)); // "...DA!" chord
      note(out, { freq: N.C3, type: 'sine', start: 0.13, dur: 1.1, vol: 0.5, attack: 0.02 }); // sub-bass
      [N.C6, N.E6, N.G6, N.C7, N.E7, N.G7, N.C8].forEach((f, i) => {
        note(out, { freq: f, type: 'triangle', start: 0.3 + i * 0.055, dur: 0.3, vol: 0.12, attack: 0.003 });
      });
      shimmer(out, N.C7, 0.5, 1.2, 0.05);
    },
  };

  // Echo and length of each tier sound (used by newBus).
  const TIER_BUS = {
    Common: { seconds: 0.15 },
    Familiar: { seconds: 0.45 },
    Uncommon: { seconds: 0.65 },
    Rare: { seconds: 1, echo: { time: 0.16, feedback: 0.25, wet: 0.35 } },
    Legendary: { seconds: 1.8, echo: { time: 0.19, feedback: 0.45, wet: 0.45 } },
  };

  // A quiet high sine whose volume wobbles 9 times a second (tremolo) = "shimmer".
  function shimmer(out, freq, start, dur, vol) {
    const t = ctx.currentTime + start;
    const lfo = ctx.createOscillator();  // low-frequency oscillator that moves the volume
    const depth = ctx.createGain();
    lfo.frequency.value = 9;
    depth.gain.value = vol * 0.5;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(vol, t + 0.1);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    lfo.connect(depth).connect(env.gain);
    const osc = ctx.createOscillator();
    osc.frequency.value = freq;
    osc.connect(env).connect(out);
    osc.start(t); lfo.start(t);
    osc.stop(t + dur + 0.02); lfo.stop(t + dur + 0.02);
  }

  const tier = play((tierName) => {
    const make = TIERS[tierName];
    if (!make) return;
    const { seconds, echo } = TIER_BUS[tierName];
    make(newBus(seconds, echo));
  });

  // End screen: one very quiet blip per square, higher for rarer tiers.
  const BLIP = { Common: N.E4, Familiar: N.G4, Uncommon: N.C5, Rare: N.E5, Legendary: N.G5 };
  const blip = play((tierName, start = 0) => {
    note(master, { freq: BLIP[tierName] || 196, type: 'sine', start, dur: 0.09, vol: 0.18, attack: 0.005 });
  });

  function setMuted(value) {
    muted = Boolean(value);
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    if (muted && tierBus && ctx) tierBus.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
    if (!muted) unlock(); // unmuting is a click (a user gesture), so the context may be created now
  }

  return {
    unlock, setMuted, isMuted: () => muted,
    keyTick, suggestion, wrong, tier, timeout, tick, click, blip,
  };
})();
