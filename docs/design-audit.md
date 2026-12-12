# Design audit after Update 4

Elements that still look generic or AI-made. Nothing here was changed in Update 4; pick what to do next.

1. **Fake macOS title bar** (three colored dots, "kryption — zsh", green ">" favicon). Template chrome that says "terminal app", not "Kryption". Proposal: a slim header with a small wordmark and the sound toggle; a favicon made from the K of the wordmark.
2. **GitHub dark palette.** `#0d1117`, `#161b22`, `#3fb950` and `#58a6ff` are GitHub's own colors. Proposal: an own base (for example a blue-black ink with a warm grey surface) and one signature color that is not green.
3. **Terminal cosplay copy:** `// comments`, `$ whoami`, `./start.sh`, `## TODAY'S TOP` in uppercase, `$ name --git-command`. Proposal: plain sentence-case labels ("Your nickname", "Play today's round", "Today's top").
4. **Button pair:** a solid green primary next to a blue outlined secondary, both with the same radius and height. Proposal: give the main action the identity (Unbounded label, own shape) and make practice a quieter text button.
5. **One radius and one shadow for everything:** window 12 px, inputs, buttons and squares 6-8 px, the same soft drop shadow under the window. Proposal: a deliberate radius scale (window, controls, small marks) and no default shadow.
6. **"What others answered" chart:** blue rounded bars, the generic default. Proposal: reuse the ledger scale (thin 4 px bars on the 0-30 % track, each bar in the tier color that answer would get).
7. **Middle-dot meta strings and arrow suffixes:** "5 prompts · 20s each · ...", "today: 0 players · 0 answers", "next →", "submit ⏎". Proposal: short sentences, and buttons that say what happens ("Next prompt", "Send answer").
8. **Green radial glow behind the window.** A decorative gradient wash with no meaning. Proposal: a flat background, or a faint texture tied to the subject (for example a cipher grid) if it needs depth.
