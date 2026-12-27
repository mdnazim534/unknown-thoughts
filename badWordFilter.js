const words = require('./badwords.json');
const leet = { '@': 'a', '0': 'o', '1': 'i', '$': 's', '3': 'e' };
const squash = s => s.replace(/(.)\1+/gu, '$1');
function normalize(text) {
  return String(text).normalize('NFC').toLowerCase()
    .replace(/[\u200B-\u200D]/g, '')
    .replace(/[@$013]/g, c => leet[c])
    .replace(/(?<=[\p{L}\p{M}])[.*_\-]+(?=[\p{L}\p{M}])/gu, '')
    .split(/[^\p{L}\p{M}]+/u).filter(Boolean);
}
const banned = words.map(w => squash(normalize(w).join(' ')));
module.exports = function isProfane(text) {
  const out = []; let run = '';
  for (const t of normalize(text)) {
    if ([...t].length === 1) { run += t; continue; } // "f u c k"
    if (run) out.push(run);
    run = ''; out.push(t);
  }
  if (run) out.push(run);
  const line = ' ' + out.map(squash).join(' ') + ' ';
  return banned.some(w => ['', 's', 'ing', 'ed', 'er'].some(x => line.includes(` ${w}${x} `)));
};
