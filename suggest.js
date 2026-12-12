'use strict';
// suggest.js — "Did you mean ...?" for answers with small typos.
// Copied from suggest.reference.js; the rules are unchanged:
//   - the typed text needs at least 3 normalized characters
//   - candidates shorter than 3 characters are never suggested
//   - max 1 typo for words up to 5 characters, max 2 typos for longer words
//   - an adjacent swap ("pyhton") counts as ONE typo
//   - on a tie the answer with the higher seed (more popular) wins
// Only change: normalize() now comes from normalize.js (shared with game.js).

const { normalize } = require('./normalize');

// Damerau-Levenshtein distance (optimal string alignment): an adjacent swap counts as ONE edit.
// d[i][j] = edits needed to turn the first i letters of a into the first j letters of b.
function editDistance(a, b) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      // delete, insert, replace (or keep)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      // swap of two neighbour letters
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

// question.answers = [{ name, seed, aliases? }]
// Returns the text to show in "Did you mean: ...?" or null.
function suggest(question, typed) {
  const input = normalize(typed);
  if (input.length < 3) return null; // too short to guess

  let best = null; // { form, dist, seed }
  for (const answer of question.answers) {
    for (const form of [answer.name, ...(answer.aliases || [])]) {
      const candidate = normalize(form);
      if (candidate.length < 3) continue;           // never suggest 1-2 letter answers (ls, cd, X ...)
      const longest = Math.max(input.length, candidate.length);
      const maxDist = longest <= 5 ? 1 : 2;         // short words: 1 typo, longer words: 2 typos
      const dist = editDistance(input, candidate);
      if (dist === 0 || dist > maxDist) continue;   // dist 0 = exact match, handled elsewhere
      if (!best || dist < best.dist || (dist === best.dist && answer.seed > best.seed)) {
        best = { form, dist, seed: answer.seed };
      }
    }
  }
  return best ? best.form : null;
}

module.exports = { editDistance, suggest };
