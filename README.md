# Opening Trainer

A free, local-only chess opening trainer: store your repertoire as a move tree and
drill it with spaced repetition (FSRS). No server, no account — everything lives in
your browser's IndexedDB.

## Run it

```bash
npm install
npm run dev        # open the URL it prints (http://localhost:5173)
npm test           # unit tests
npm run build      # static build in dist/ (any static host works)
```

On first run the openings in [`data/`](data/) are imported automatically:

- **Alien Gambit** (White, against the Caro-Kann: 1.e4 c6 2.d4 d5 3.Nc3 dxe4 4.Nxe4 Nf6
  5.Ng5 h6 6.Nxf7), through White's 10th move.
- **Caro-Kann** (Black, 1.e4 c6), through Black's 10th move: the Classical with 4...Bf5,
  3...Bf5 against the Advance, and White's other second moves.
- **Slav** (Black, 1.d4 d5 2.c4 c6), through Black's 10th move, plus White's non-2.c4
  tries after 1.d4 d5 (2.Bf4 London, 2.Nf3, 2.e3, ...).

The opponent's moves come from the Lichess opening explorer (at least 2.5% of games
and 200 games at that position). The comment at the top of each file in `data/`
describes its sources and method. On Black repertoires the board is flipped and
White's moves are played for you.

When a bundled PGN changes, an existing browser database picks up the new moves
on the next load, and cards you have already studied keep their schedule.

## Using it

- **Learn** — the app picks the next line with unlearned moves, shows it once
  (arrows + comments, ←/→ to step), then you play it back. There is no daily
  limit: keep learning until every line is learned.
- **Random** — quizzes a random line whose moves you have all learned, over and
  over, for practice. It never changes your review schedule.
- **Review** — due cards are grouped by line. The app auto-plays the line from the
  start and stops at each due move. Grading is automatic:

  | On the board                         | FSRS grade |
  | ------------------------------------ | ---------- |
  | right first try, under 3 s           | Easy       |
  | right first try                      | Good       |
  | right after one wrong try            | Hard       |
  | two wrong tries, or you used a hint  | Again      |

  A card graded Again comes back later in the same session until you play it right.
- **Edit** — play moves on the board to add them (one move of yours per position,
  any number of opponent replies), click a move to go there, ✕ to delete a move
  (positions still reachable by another move order are kept), and comment on moves.
- **Backup** — Export/Import JSON backup on the home page (import replaces
  everything). Each repertoire can also be exported as PGN.

Positions are keyed by FEN without move counters, so transpositions share one
node and one card.

## Add another opening

Openings are data, not code. Two ways:

1. **From the app:** on the home page, *Import PGN* next to a repertoire (or paste
   PGN in the editor). Variations become branches and `{ comments }` show while
   learning.
2. **Bundled, loaded on first run:** drop a `.pgn` file into `data/` with these
   headers, then reload the app:

   ```
   [Color "black"]               ; the side you play: "white" or "black" (required)
   [Repertoire "Black"]          ; repertoire to add it to; created if missing
   [RenamedFrom "Old name"]      ; optional: rename that repertoire in place, keeping progress
   ```

   A file is imported again whenever its content changes. Imports only add moves,
   so learning progress is kept; to remove a line, delete it in the editor.
   Several openings for the same color can share one repertoire.

PGN rules that matter:

- Put a variation right **after** the move it replaces: `3. Nc3 dxe4 (3... Nf6 4. e5) 4. Nxe4`.
- Give only **one move of yours** per position. If a PGN offers two, the first is
  kept and the import reports a conflict.
- Order opponent replies by importance: the main line is taught first, then
  variations in the order written.
- `npm test` checks every file in `data/` for illegal moves and conflicts.

### Build an opening from the Lichess explorer

`tools/opening-builder/` builds a bundled PGN from Lichess game statistics, the
way `data/alien-gambit.pgn` was built. Each opening has a folder in
`tools/opening-builder/openings/<name>/`:

- `config.json`: output file, your color, how deep to go (`throughMove`), your
  fixed main line, `choices` (moves of yours pinned at given positions, each with
  a `why`), opponent moves to restrict, explorer filters and thresholds
- `header.txt`: the comment block at the top of the PGN. `{{LINES}}`,
  `{{POSITIONS}}`, `{{TREE_LINES}}`, `{{TREE_MOVES}}`, `{{OVERRIDES}}` and
  `{{NOEVAL}}` are filled in.
- generated and committed: `crawl.json` (explorer data), `evals.json`,
  `cloud-cache.json`, `check-report.json`, `overrides.json`

To start a new opening, copy `openings/alien-gambit/` and edit `config.json` and
`header.txt`. Delete the copied `crawl.json`, `evals.json`, `check-report.json`
and `overrides.json`; `cloud-cache.json` can stay, since it's only a cache.

Steps (Node 22.18+):

1. `npm run opening:prepare <name>` writes `openings/<name>/console.js`. It holds
   the settings and pins every move of yours already in the output PGN, so
   existing review progress stays valid.
2. Sign in at lichess.org (the explorer only answers signed-in requests). Open the
   browser's devtools console on that tab, paste `console.js` and press Enter.
   Lichess rate-limits the explorer, so a few hundred positions take 30 to 40
   minutes. Responses are cached in that tab's localStorage, so you can run it
   again to resume. When it finishes it downloads `crawl.json`; move that file
   into the opening's folder.
3. `npm run opening:check <name>` compares your moves with Lichess cloud evals
   (no sign-in needed). If it adds overrides, go back to step 1; cached
   positions aren't fetched again.
4. `npm run opening:gen <name>` writes the PGN. Comments from the previous version
   are kept, and the statistics in them are refreshed.
5. `npm test`, which includes the check that existing databases upgrade cleanly.

How moves are chosen:

- **Opponent replies:** every reply with at least `replyShare` of the games at
  that position and at least `replyMinGames` games. A line is only followed
  while its probability (the product of the reply shares) stays at or above
  `minLineShare`.
- **Your move, in this order of priority:**
  1. the `fixed` line and `choices`;
  2. moves already in the PGN;
  3. engine overrides;
  4. otherwise the best-scoring move among those with at least `candShare` of
     the games and at least `candMinGames` games.

  The check step replaces a score-picked move that is more than `maxEvalLoss`
  centipawns worse than the engine's best.
- **Transpositions:** they share one move of yours.

## Code map

- `src/lib/fen.ts` — FEN normalization, move helpers
- `src/lib/pgn.ts` — PGN parser (variations, comments, NAGs) and writer
- `src/lib/db.ts` — Dexie schema: repertoires, positions, moves, cards, reviewLog
- `src/lib/repertoire.ts` — add/delete/comment moves, PGN import/export, line enumeration
- `src/lib/scheduling.ts` — grading rules and ts-fsrs wrapper
- `src/lib/session.ts` — learn/review planning, review logging
- `src/lib/seed.ts` — imports `data/*.pgn` on first run
- `src/components/` — board (chessground), trainer, editor
- `tools/opening-builder/` — Lichess explorer crawl → checked, generated PGN in `data/`

chessground is GPL-3.0: fine for personal use; it matters only if you distribute the app.
