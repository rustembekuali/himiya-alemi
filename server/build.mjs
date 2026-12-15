// Reuse the game's question generators for the Worker without bundling the UI.
// A challenge is reproducible from the player, topic and attempt, including offline.
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
const html = readFileSync(new URL('../index.html', import.meta.url),'utf8');
function span(start, end) {
  const from = html.indexOf(start), to = html.indexOf(end, from);
  if (from < 0 || to <= from) throw new Error('Missing game source: '+start);
  return html.slice(from, to);
}
const src = [
  span('const rng=seed', 'const esc='),
  span('const shuffle=a', 'const mkC='),
  span('const pk=a', 'const T={};TP.forEach'),
  span('const studyBank=[', 'function examSet()'),
  span('function parseAns(', 'function ansTxt('),
  span('function mergeWorld(', '// End shared save merge'),
  'export {fieldsOK, mergeWorld, TP, TPI, lessonPair, parseAns, okNum, wordLevels};',
].join('\n');
mkdirSync(new URL('.generated/',import.meta.url), {recursive:true});
writeFileSync(new URL('.generated/assessment.mjs',import.meta.url),src);
