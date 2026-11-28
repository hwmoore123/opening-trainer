// Check your moves in openings/<name>/crawl.json against Lichess cloud evaluations (Stockfish).
// Writes evals.json (used for comments) and adds to overrides.json any score-picked move that is more
// than thresholds.maxEvalLoss centipawns worse than the engine's best; then re-crawl to follow them.
// usage: npm run opening:check <name>   (no sign-in needed; responses are cached in cloud-cache.json)
import { writeFileSync } from 'node:fs';
import { boardAt, extend, fixCastle, loadOpening, play, readJson } from './lib.mjs';

const o = loadOpening(process.argv[2]);
const { mine } = o;
const { maxEvalLoss, candShare, candMinGames } = o.config.thresholds;
const sign = mine === 'w' ? 1 : -1; // cloud evals are from White's point of view
const { nodes, prob } = readJson(o.file('crawl.json'));
const cacheFile = o.file('cloud-cache.json');
const cache = readJson(cacheFile, {});
const overrides = readJson(o.file('overrides.json'), {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cloud(fen) {
  const key = fen.split(' ').slice(0, 4).join(' ');
  if (key in cache) return cache[key];
  for (let i = 0; i < 5; i++) {
    const r = await fetch('https://lichess.org/api/cloud-eval?multiPv=5&fen=' + encodeURIComponent(fen));
    if (r.status === 429) { console.log('rate limited; waiting 61 s'); await sleep(61000); continue; }
    const v = r.status === 200 ? await r.json() : null; // 404 = no cloud eval for this position
    cache[key] = v ? v.pvs.map((p) => ({ m: p.moves.split(' ')[0], cp: p.mate !== undefined ? (p.mate > 0 ? 10000 : -10000) : p.cp })) : null;
    writeFileSync(cacheFile, JSON.stringify(cache));
    await sleep(700);
    return cache[key];
  }
  return null;
}

const evals = {}; // path after your move -> cp (White's view)
const added = {};
const report = [];
for (const path of Object.keys(prob)) {
  const n = nodes[path];
  if (!n || n.side !== mine || !n.choice) continue;
  const chess = boardAt(path);
  const pvs = await cloud(chess.fen());
  if (!pvs) { report.push({ path, why: n.why, status: 'no-cloud-eval' }); continue; }
  const best = pvs[0];
  const cpAfter = async (u) => {
    const hit = pvs.find((p) => p.m === fixCastle(chess, u));
    if (hit) return hit.cp;
    const c2 = boardAt(path); play(c2, u);
    const v = await cloud(c2.fen());
    return v ? v[0].cp : null;
  };
  const chosenCp = await cpAfter(n.choice);
  if (chosenCp !== null) evals[extend(path, n.choice)] = chosenCp;
  const loss = chosenCp === null ? null : sign * (best.cp - chosenCp);
  const entry = { path, why: n.why, choice: n.choice, chosenCp, best: best.m, bestCp: best.cp, loss };
  if (n.why === 'score' && (loss === null || loss > maxEvalLoss)) {
    // Replace with the best-evaluated popular move within the allowed loss, else the best-evaluated move.
    const scored = [];
    for (const m of n.moves.filter((m) => m.n >= candMinGames)) {
      const cp = await cpAfter(m.uci);
      if (cp !== null) scored.push({ ...m, cp, popular: m.n / n.total >= candShare });
    }
    const pool = scored.filter((s) => s.popular && sign * (best.cp - s.cp) <= maxEvalLoss);
    const pick = (pool.length ? pool : scored).sort((a, b) => sign * (b.cp - a.cp) || b.score - a.score)[0];
    if (pick && pick.uci !== n.choice) {
      added[path] = overrides[path] = pick.uci;
      entry.override = pick.uci;
      evals[extend(path, pick.uci)] = pick.cp;
    }
  }
  report.push(entry);
}
writeFileSync(o.file('evals.json'), JSON.stringify(evals));
writeFileSync(o.file('overrides.json'), JSON.stringify(overrides, null, 1) + '\n');
writeFileSync(o.file('check-report.json'), JSON.stringify(report, null, 1));
const noEval = report.filter((r) => r.status).length;
const worst = report.filter((r) => r.why !== 'score' && r.loss > 150);
console.log(`Checked ${report.length} moves; ${noEval} had no cloud eval; ${Object.keys(added).length} new overrides.`);
for (const r of worst) console.log(`  note: ${r.why} move ${r.choice} after ${r.path.split(',').slice(-3).join(' ')} is ${(r.loss / 100).toFixed(1)} pawns worse than ${r.best}`);
console.log(
  Object.keys(added).length
    ? `Overrides changed the tree: run npm run opening:prepare ${o.name}, crawl again (cached positions are not refetched), then check again.`
    : `No new overrides. Next: npm run opening:gen ${o.name}`,
);
