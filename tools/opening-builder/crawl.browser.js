// Lichess opening-explorer crawler. Do not run this file directly: `npm run opening:prepare <name>`
// writes console.js (this file with the opening's settings filled in). Paste that into the devtools
// console of a signed-in https://lichess.org tab. The explorer only answers signed-in requests.
//
// It walks the tree breadth-first:
// - on your move it follows ONE move: overrides > fixed/kept moves > best score among popular moves;
// - on the opponent's move it follows every reply above the share/game thresholds, while the line's
//   probability (product of reply shares) stays above minLineShare.
// Responses are cached in localStorage, so re-running after changing overrides only fetches new
// positions. Lichess rate-limits: on a 429 the script waits 65 s and carries on (about every 35 requests).
// When finished it downloads crawl.json; move it into the opening's folder.
(async () => {
  const S = /*SETTINGS*/ {} /*END*/;
  const cacheKey = 'openingBuilderCache:' + S.name;
  const C = (window.__crawl = { nodes: JSON.parse(localStorage.getItem(cacheKey) || '{}'), prob: {}, requests: 0, waits: 0, errors: [] });
  // The cache is best-effort: if localStorage is full the crawl carries on without it.
  const save = () => { try { localStorage.setItem(cacheKey, JSON.stringify(C.nodes)); } catch { console.warn('cache not saved (storage full)'); } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const url = (play) => 'https://explorer.lichess.org/lichess?variant=standard&play=' + play + '&speeds=' + S.speeds + '&ratings=' + S.ratings + '&source=analysis';
  const sign = S.mine === 'w' ? 1 : -1;
  async function get(path) {
    for (let a = 0; a < 10; a++) {
      const r = await fetch(url(path), { credentials: 'include' });
      C.requests++;
      if (r.status === 429) { C.waits++; console.log('rate limited; waiting 65 s'); await sleep(65000); continue; }
      if (!r.ok) throw new Error(r.status + ' for ' + (path || 'start') + (r.status === 401 ? ' (sign in to lichess.org first)' : ''));
      return r.json();
    }
    throw new Error('still rate limited at ' + path);
  }
  // score = White's score (wins + draws/2); kept that way so saved crawls stay comparable.
  const mk = (m, total) => { const n = m.white + m.draws + m.black; return { uci: m.uci, san: m.san, n, share: n / total, score: (m.white + m.draws / 2) / n }; };
  const myScore = (c) => (sign === 1 ? c.score : 1 - c.score);
  const pick = (path, moves) => {
    if (S.overrides[path]) return { choice: S.overrides[path], why: 'override' };
    if (S.fixed[path]) return { choice: S.fixed[path], why: 'fixed' };
    if (S.keep[path]) return { choice: S.keep[path], why: 'kept' };
    const ok = moves.filter((c) => c.n >= S.candMinGames);
    if (!ok.length) return { choice: null, why: 'thin' };
    const popular = ok.filter((c) => c.share >= S.candShare);
    const pool = (popular.length ? popular : ok).slice().sort((a, b) => myScore(b) - myScore(a));
    return { choice: pool[0].uci, why: 'score' };
  };
  const queue = [[S.start, 1]];
  try {
    while (queue.length) {
      const [path, prob] = queue.shift();
      const ply = path ? path.split(',').length : 0;
      if (ply >= S.maxPly) continue;
      C.prob[path] = prob;
      let node = C.nodes[path];
      if (!node) {
        const data = await get(path);
        const total = data.white + data.draws + data.black;
        node = C.nodes[path] = { side: ply % 2 === 0 ? 'w' : 'b', total, moves: data.moves.map((m) => mk(m, total)) };
        if (C.requests % 20 === 0) { save(); console.log(Object.keys(C.prob).length + ' positions so far'); }
        await sleep(300);
      }
      if (node.side === S.mine) {
        Object.assign(node, pick(path, node.moves));
        if (node.choice) queue.push([path ? path + ',' + node.choice : node.choice, prob]);
      } else {
        const only = S.onlyReplies[path];
        node.keep = only
          ? node.moves.filter((r) => only.includes(r.uci))
          : node.moves.filter((r) => r.share >= S.replyShare && r.n >= S.replyMinGames && prob * r.share >= S.minLineShare);
        for (const r of node.keep) queue.push([path ? path + ',' + r.uci : r.uci, only ? prob : prob * r.share]);
      }
    }
  } catch (e) {
    C.errors.push(String(e));
  }
  save();
  if (C.errors.length) { console.error('crawl stopped:', C.errors, '- run it again to resume from the cache'); return; }
  // Only the reached nodes go in the file.
  const nodes = {};
  for (const p of Object.keys(C.prob)) if (C.nodes[p]) nodes[p] = C.nodes[p];
  const json = JSON.stringify({ name: S.name, settings: S, nodes, prob: C.prob });
  window.__crawlResult = json;
  if (window.openingBuilderNoDownload) { console.log('done; result in window.__crawlResult'); return; }
  const blob = new Blob([json], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'crawl.json' });
  document.body.append(a); a.click(); a.remove();
  console.log(`done: ${Object.keys(C.prob).length} positions, ${C.requests} requests. Downloaded crawl.json.`);
})();
