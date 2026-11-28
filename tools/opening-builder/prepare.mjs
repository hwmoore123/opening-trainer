// Write openings/<name>/console.js: the browser crawler with this opening's settings, the moves
// already in its PGN (kept, so existing users' progress stays valid) and engine overrides filled in.
// usage: npm run opening:prepare <name>
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { parsePgn } from '../../src/lib/pgn.ts';
import { ROOT, loadOpening, readJson } from './lib.mjs';

const o = loadOpening(process.argv[2]);
const { config, mine, maxPly } = o;

// Explorer paths spell castling king-takes-rook (e1h1); use that spelling everywhere.
const EXPLORER_CASTLE = { e1g1: 'e1h1', e1c1: 'e1a1', e8g8: 'e8h8', e8c8: 'e8a8' };
const toUci = (m) => {
  const u = m.from + m.to + (m.promotion ?? '');
  return m.piece === 'k' && EXPLORER_CASTLE[u] ? EXPLORER_CASTLE[u] : u;
};
const sanPath = (line) => {
  const c = new Chess();
  return line ? line.trim().split(/\s+/).map((s) => toUci(c.move(s))) : [];
};

// fixed: your moves along config.fixed (a SAN line); every prefix where it's your turn is pinned.
const fixed = {};
{
  const ucis = sanPath(config.fixed);
  ucis.forEach((u, i) => {
    if ((i % 2 === 0) === (mine === 'w')) fixed[ucis.slice(0, i).join(',')] = u;
  });
}
// choices: pinned moves of yours at specific positions ({ after: SAN line, play: SAN, why: note }).
for (const ch of config.choices ?? []) {
  const c = new Chess();
  const path = sanPath(ch.after);
  for (const s of ch.after.trim().split(/\s+/).filter(Boolean)) c.move(s);
  if ((c.turn() === 'w') !== (mine === 'w')) throw new Error(`choice after "${ch.after}": it is not your move`);
  fixed[path.join(',')] = toUci(c.move(ch.play));
}
// onlyReplies: restrict the opponent at given positions (e.g. only 1...c6 for a Caro-Kann gambit).
const onlyReplies = {};
for (const [line, replies] of Object.entries(config.onlyReplies ?? {})) {
  const path = sanPath(line);
  const c = new Chess();
  for (const s of line.trim().split(/\s+/).filter(Boolean)) c.move(s);
  onlyReplies[path.join(',')] = replies.map((s) => toUci(new Chess(c.fen()).move(s)));
}

// keep: every move of yours already in the output PGN, by explorer path.
const keep = {};
const out = join(ROOT, config.output);
if (existsSync(out)) {
  const games = parsePgn(readFileSync(out, 'utf8')).filter((g) => g.children.length);
  const walk = (nodes, path, fen) => {
    for (const n of nodes) {
      const c = new Chess(fen);
      const m = c.move(n.san);
      if (m.color === mine) keep[path.join(',')] = toUci(m);
      walk(n.children, [...path, toUci(m)], c.fen());
    }
  };
  for (const g of games) walk(g.children, [], new Chess().fen());
}

const settings = {
  name: o.name,
  mine,
  maxPly,
  start: '',
  speeds: config.explorer.speeds,
  ratings: config.explorer.ratings,
  ...config.thresholds,
  fixed,
  onlyReplies,
  keep,
  overrides: readJson(o.file('overrides.json'), {}),
};
const src = readFileSync(new URL('./crawl.browser.js', import.meta.url), 'utf8');
const js = src.replace(/\/\*SETTINGS\*\/[\s\S]*?\/\*END\*\//, JSON.stringify(settings));
writeFileSync(o.file('console.js'), js);
console.log(`Wrote ${o.file('console.js')}
  ${Object.keys(fixed).length} fixed, ${Object.keys(keep).length} kept and ${Object.keys(settings.overrides).length} overridden moves.
Next: sign in at https://lichess.org, open the browser devtools console on that tab, paste the file's
contents and press Enter. When it finishes it downloads crawl.json: move that to ${o.file('crawl.json')}
and run: npm run opening:check ${o.name}`);
