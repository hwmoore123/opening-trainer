// Generate the opening's PGN (config.output) from crawl.json + evals.json + header.txt.
// Comments the previous PGN had on the same moves are carried over (minus the generated statistics,
// which are recomputed), and its moves are kept where the crawl agrees on the position.
// usage: npm run opening:gen <name> [-- --old path/to/previous.pgn]   (default: the current output)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { linesToPgn, parsePgn } from '../../src/lib/pgn.ts';
import { normalizeFen } from '../../src/lib/fen.ts';
import { ROOT, extend, loadOpening, play, readJson } from './lib.mjs';

const o = loadOpening(process.argv[2]);
const { config, mine, maxPly } = o;
const oldArg = process.argv.indexOf('--old');
const oldFile = oldArg > 0 ? process.argv[oldArg + 1] : join(ROOT, config.output);
const crawl = readJson(o.file('crawl.json'));
const nodes = {};
for (const p of Object.keys(crawl.prob)) if (crawl.nodes[p]) nodes[p] = crawl.nodes[p];
const evals = readJson(o.file('evals.json'), {});
const overrides = readJson(o.file('overrides.json'), {});
const noEval = readJson(o.file('check-report.json'), []).filter((r) => r.status).length;
const Side = mine === 'w' ? 'White' : 'Black';

// Strip the generated statistics (current and v1 formats) from a comment; the rest is the author's.
const splitComment = (text) => ({
  author: text
    .replace(/^\d+% of [\d.]+[KMB]? games\.?\s*/, '')
    .replace(/\.?\s*Lichess: (White|Black) scores \d+% in [\d.]+[KMB]? games/, '')
    .replace(/\.?\s*engine (-?#|[+-]\d+\.\d)/, '')
    .replace(/^\d+%\.?\s*/, '')
    .replace(/^Lichess top:?\s*/, '')
    .trim(),
  hadStats: /Lichess: (White|Black) scores/.test(text),
});
// Castling spelled one way (chess.js e1g1) in comment keys; the crawl may use the explorer's e1h1.
const uciOf = (m) => m.from + m.to + (m.promotion ?? '');
const keyOf = (path) => {
  const c = new Chess();
  return (path ? path.split(',') : []).map((u) => uciOf(play(c, u))).join(',');
};

// Previous file: author comments by path and your move by position.
const oldComments = {};
const oldByFen = {};
if (existsSync(oldFile)) {
  for (const g of parsePgn(readFileSync(oldFile, 'utf8')).filter((x) => x.children.length)) {
    const walk = (ns, path, fen) => {
      for (const n of ns) {
        const c = new Chess(fen);
        const m = c.move(n.san);
        if (m.color === mine) oldByFen[normalizeFen(fen)] = uciOf(m);
        const p = extend(path, uciOf(m));
        if (n.comment) oldComments[p] = splitComment(n.comment);
        walk(n.children, p, c.fen());
      }
    };
    walk(g.children, '', new Chess().fen());
  }
}

const fmtN = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K' : String(n));
const fmtEval = (cp) => (Math.abs(cp) >= 9000 ? (cp > 0 ? '#' : '-#') : (cp >= 0 ? '+' : '') + (cp / 100).toFixed(1));
const sameMove = (fen, a, b) => {
  const c1 = new Chess(fen), c2 = new Chess(fen);
  return play(c1, a)?.san === play(c2, b)?.san;
};

// One move of yours per position (transpositions): choose a canonical path per normalized FEN.
const RANK = { fixed: 4, kept: 3, override: 2, score: 1 };
const rank = (n) => RANK[n.why] ?? 0;
const canon = {};
{
  const walk = (path, fen, ply) => {
    const node = nodes[path];
    if (!node || ply >= maxPly) return;
    if (node.side === mine) {
      const k = normalizeFen(fen);
      const prev = oldByFen[k];
      if (prev && node.why !== 'fixed') {
        if (!node.choice || !sameMove(fen, node.choice, prev)) node.choice = prev;
        node.why = 'kept';
      }
      if (!node.choice) return;
      const cur = canon[k];
      if (!cur || rank(node) > rank(nodes[cur]) || (rank(node) === rank(nodes[cur]) && path.split(',').length < cur.split(',').length)) canon[k] = path;
      const c = new Chess(fen);
      play(c, node.choice);
      walk(extend(path, node.choice), c.fen(), ply + 1);
    } else {
      for (const r of node.keep ?? []) {
        const c = new Chess(fen);
        play(c, r.uci);
        walk(extend(path, r.uci), c.fen(), ply + 1);
      }
    }
  };
  walk('', new Chess().fen(), 0);
}

let treeLeaves = 0;
let treeMoves = 0;
let overridden = 0;
const edges = new Map(); // from -> Set(to), for counting lines the way the app does

// path: the crawl's key; key: the same line with chess.js castling, for comment lookup.
function build(path, key, fen, ply) {
  const node = nodes[path];
  if (!node || ply >= maxPly) return [];
  if (node.side === mine) {
    const rep = canon[normalizeFen(fen)];
    if (rep !== undefined && rep !== path && nodes[rep].choice !== node.choice) return build(rep, keyOf(rep), fen, ply);
    if (!node.choice) return [];
    const chess = new Chess(fen);
    const m = play(chess, node.choice);
    const p = extend(path, node.choice);
    const k = extend(key, uciOf(m));
    treeMoves++;
    if (overrides[path] && sameMove(fen, overrides[path], node.choice)) overridden++;
    const old = oldComments[k];
    const stats = (node.why !== 'kept' && node.why !== 'fixed') || old?.hadStats;
    const cand = node.moves.find((c) => c.uci === node.choice);
    const parts = [];
    if (old?.author) parts.push(old.author);
    if (stats && cand) parts.push(`Lichess: ${Side} scores ${Math.round((mine === 'w' ? cand.score : 1 - cand.score) * 100)}% in ${fmtN(cand.n)} games`);
    if (stats && evals[p] !== undefined) parts.push(`engine ${fmtEval(evals[p])}`);
    addEdge(fen, chess.fen());
    const children = build(p, k, chess.fen(), ply + 1);
    if (!children.length) treeLeaves++;
    return [{ san: m.san, comment: parts.join('. ') || undefined, children }];
  }
  const out = [];
  for (const r of [...(node.keep ?? [])].sort((a, b) => b.n - a.n)) {
    const c = new Chess(fen);
    const m = play(c, r.uci);
    const p = extend(path, r.uci);
    const k = extend(key, uciOf(m));
    const parts = [`${Math.round(r.share * 100)}% of ${fmtN(r.n)} games`];
    if (oldComments[k]?.author) parts.push(oldComments[k].author);
    const children = build(p, k, c.fen(), ply + 1);
    if (children.length) addEdge(fen, c.fen()); // the app only stores moves that lead to one of yours
    out.push({ san: m.san, comment: parts.join('. '), children });
  }
  return out;
}
function addEdge(from, to) {
  const f = normalizeFen(from), t = normalizeFen(to);
  if (!edges.has(f)) edges.set(f, new Set());
  edges.get(f).add(t);
}

const tree = build('', '', new Chess().fen(), 0);

// Same counting as enumerateLines in src/lib/repertoire.ts: a position reached a second time ends the line.
let lines = 0;
{
  const expanded = new Set();
  const dfs = (fen, depth, onPath) => {
    const kids = [...(edges.get(fen) ?? [])].filter((t) => !onPath.has(t));
    if (!kids.length || expanded.has(fen)) { if (depth) lines++; return; }
    expanded.add(fen);
    for (const t of kids) { onPath.add(t); dfs(t, depth + 1, onPath); onPath.delete(t); }
  };
  const root = normalizeFen(new Chess().fen());
  dfs(root, 0, new Set([root]));
}
const positions = [...edges.keys()].filter((f) => f.split(' ')[1] === mine).length;

const header = readFileSync(o.file('header.txt'), 'utf8')
  .replaceAll('{{LINES}}', String(lines))
  .replaceAll('{{POSITIONS}}', String(positions))
  .replaceAll('{{TREE_LINES}}', String(treeLeaves))
  .replaceAll('{{TREE_MOVES}}', String(treeMoves))
  .replaceAll('{{OVERRIDES}}', String(overridden))
  .replaceAll('{{NOEVAL}}', String(noEval));
writeFileSync(join(ROOT, config.output), header + '\n' + linesToPgn({ ...config.pgnHeaders, Result: '*' }, tree));
console.log(`Wrote ${config.output}: ${lines} lines, ${positions} positions where you move (${treeLeaves} lines / ${treeMoves} moves before transpositions merge), ${overridden} engine overrides, ${noEval} unchecked.`);
console.log('Next: npm test (checks it imports cleanly and upgrades existing databases).');
