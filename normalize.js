// normalize.js — one normalization for the whole game.
// Used by game.js (exact match) and suggest.js ("did you mean"), so both always agree.

// "VS-Code", "vs code", "VSCode" -> "vscode";  "<div>" -> "div";  ".py" -> "py";  "C++" -> "c++"
// NFKC turns full-width characters (e.g. "ＶＳ") into normal ones.
// Korean syllables (가-힣) are kept, because some aliases are written in Korean (e.g. "카톡").
function normalize(text) {
  return String(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9+#가-힣]/g, '');
}

module.exports = { normalize };
