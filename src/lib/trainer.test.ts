import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { TrainerDB } from './db';
import { START_FEN, normalizeFen, playMove } from './fen';
import { parsePgn } from './pgn';
import {
  addMove,
  createRepertoire,
  deleteMove,
  enumerateLines,
  exportRepertoirePgn,
  importPgn,
  MoveConflictError,
} from './repertoire';
import { applyGrade, gradeAttempt, newCardState, Rating, State } from './scheduling';
import { planLearnLine, planRandomLine, planReview, recordAttempt } from './session';
import { exportDatabase, importDatabase } from './backup';
import type { Card } from './db';

let db: TrainerDB;
let n = 0;
beforeEach(() => {
  db = new TrainerDB(`test-${n++}`);
});

const fenAfter = (...sans: string[]) => {
  let fen = normalizeFen(START_FEN);
  for (const s of sans) fen = playMove(fen, s)!.toFen;
  return fen;
};

describe('normalizeFen', () => {
  it('drops move counters', () => {
    expect(normalizeFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')).toBe(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
    );
    expect(normalizeFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 12 40')).toBe(
      normalizeFen(START_FEN),
    );
  });

  it('drops an en-passant square when no capture is possible', () => {
    // After 1.e4 the FEN may carry e3, but Black cannot capture en passant.
    expect(normalizeFen('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1')).toBe(
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -',
    );
  });

  it('keeps an en-passant square when the capture is legal', () => {
    // 1.e4 a6 2.e5 d5: exd6 e.p. is legal.
    const fen = fenAfter('e4', 'a6', 'e5', 'd5');
    expect(fen.endsWith(' d6')).toBe(true);
  });

  it('gives the same key for the same position reached by different move orders', () => {
    expect(fenAfter('Nf3', 'Nf6', 'd4')).toBe(fenAfter('d4', 'Nf6', 'Nf3'));
    // Knights out and back: identical to the start position once counters are dropped.
    expect(fenAfter('Nf3', 'Nf6', 'Ng1', 'Ng8')).toBe(normalizeFen(START_FEN));
    // Different move orders to the same squares and side to move.
    expect(fenAfter('Nf3', 'Nf6', 'Ng1')).toBe(fenAfter('Nc3', 'Nf6', 'Nb1'));
  });
});

describe('transposition merging', () => {
  it('shares one node and one card across move orders', async () => {
    const rep = await createRepertoire(db, 'W', 'white');
    // Line A: 1.d4 Nf6 2.Nf3 d5 3.e3   Line B: 1.Nf3 Nf6 2.d4 d5 (transposes) 3.e3
    let fen = normalizeFen(START_FEN);
    for (const san of ['d4', 'Nf6', 'Nf3', 'd5', 'e3']) fen = (await addMove(db, rep, fen, san))!.toFen;
    fen = normalizeFen(START_FEN);
    // 1.Nf3 is a second "my move" at the root: allowed only by replacing. Use a black-first
    // transposition instead: 1.d4 d5 2.Nf3 Nf6 reaches the same position.
    fen = fenAfter('d4');
    for (const san of ['d5', 'Nf3', 'Nf6']) fen = (await addMove(db, rep, fen, san))!.toFen;
    expect(fen).toBe(fenAfter('d4', 'Nf6', 'Nf3', 'd5'));

    const cardsAt = await db.cards.where({ repertoireId: rep, fromFen: fen }).toArray();
    expect(cardsAt).toHaveLength(1);
    const positions = await db.positions.where({ repertoireId: rep, fen }).count();
    expect(positions).toBe(1);
    const incoming = await db.moves.where({ repertoireId: rep, toFen: fen }).count();
    expect(incoming).toBe(2);
    // 3.e3 was stored once and is now reachable from both paths.
    expect(await db.moves.where({ repertoireId: rep, fromFen: fen }).count()).toBe(1);
  });

  it('allows only one move of mine per position', async () => {
    const rep = await createRepertoire(db, 'W', 'white');
    await addMove(db, rep, START_FEN, 'e4');
    await expect(addMove(db, rep, START_FEN, 'd4')).rejects.toBeInstanceOf(MoveConflictError);
    // Several opponent replies are fine.
    await addMove(db, rep, fenAfter('e4'), 'c6');
    await addMove(db, rep, fenAfter('e4'), 'e5');
    expect(await db.moves.where({ repertoireId: rep, fromFen: fenAfter('e4') }).count()).toBe(2);
    expect(await db.cards.where({ repertoireId: rep }).count()).toBe(1); // only my move has a card
  });

  it('deleting a move keeps positions still reachable another way', async () => {
    const rep = await createRepertoire(db, 'B', 'black');
    // Two white move orders to the same position, Black answers ...d5 there.
    for (const line of [
      ['d4', 'Nf6', 'Nf3', 'd5'],
      ['Nf3', 'Nf6', 'd4'],
    ]) {
      let fen = normalizeFen(START_FEN);
      for (const san of line) fen = (await addMove(db, rep, fen, san))!.toFen;
    }
    const shared = fenAfter('d4', 'Nf6', 'Nf3');
    const viaD4 = (await db.moves.where({ repertoireId: rep, fromFen: normalizeFen(START_FEN) }).toArray()).find(
      (m) => m.san === 'd4',
    )!;
    await deleteMove(db, viaD4.id!);
    // ...d5 survives because 1.Nf3 Nf6 2.d4 still reaches it.
    expect(await db.cards.get([rep, shared])).toBeDefined();
    const viaNf3 = (await db.moves.where({ repertoireId: rep, fromFen: normalizeFen(START_FEN) }).toArray())[0];
    await deleteMove(db, viaNf3.id!);
    expect(await db.cards.where({ repertoireId: rep }).count()).toBe(0);
    expect(await db.moves.where({ repertoireId: rep }).count()).toBe(0);
  });
});

describe('grading → FSRS', () => {
  it('maps board results to grades', () => {
    expect(gradeAttempt({ misses: 0, usedHint: false, timeMs: 1200 })).toBe(Rating.Easy);
    expect(gradeAttempt({ misses: 0, usedHint: false, timeMs: 2999 })).toBe(Rating.Easy);
    expect(gradeAttempt({ misses: 0, usedHint: false, timeMs: 3000 })).toBe(Rating.Good);
    expect(gradeAttempt({ misses: 0, usedHint: false, timeMs: 9000 })).toBe(Rating.Good);
    expect(gradeAttempt({ misses: 1, usedHint: false, timeMs: 500 })).toBe(Rating.Hard);
    expect(gradeAttempt({ misses: 2, usedHint: false, timeMs: 500 })).toBe(Rating.Again);
    expect(gradeAttempt({ misses: 0, usedHint: true, timeMs: 500 })).toBe(Rating.Again);
    expect(gradeAttempt({ misses: 1, usedHint: true, timeMs: 500 })).toBe(Rating.Again);
    expect(gradeAttempt({ misses: 0, usedHint: false, timeMs: 4000 }, 5000)).toBe(Rating.Easy);
  });

  const base = (): Card => ({ repertoireId: 1, fromFen: 'x', moveId: 1, ...newCardState(new Date('2026-01-01')) });

  it('schedules better grades further out', () => {
    const now = new Date('2026-01-01T10:00:00Z');
    const dues = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy].map((g) => applyGrade(base(), g, now).due);
    for (let i = 1; i < dues.length; i++) expect(dues[i]).toBeGreaterThanOrEqual(dues[i - 1]);
    const easy = applyGrade(base(), Rating.Easy, now);
    expect(easy.state).toBe(State.Review);
    expect(easy.introducedAt).toBe(now.getTime());
    expect(easy.reps).toBe(1);
  });

  it('counts a lapse when a review card is graded Again', () => {
    let c = applyGrade(base(), Rating.Easy, new Date('2026-01-01'));
    c = applyGrade(c, Rating.Again, new Date(c.due));
    expect(c.lapses).toBe(1);
    expect(c.state).toBe(State.Relearning);
  });

  it('recordAttempt persists the card and appends to the review log', async () => {
    const rep = await createRepertoire(db, 'W', 'white');
    await addMove(db, rep, START_FEN, 'e4');
    const res = await recordAttempt(db, rep, normalizeFen(START_FEN), { misses: 1, usedHint: false, timeMs: 800 }, 's1', 'learn');
    expect(res?.grade).toBe(Rating.Hard);
    const card = await db.cards.get([rep, normalizeFen(START_FEN)]);
    expect(card!.state).not.toBe(State.New);
    const logs = await db.reviewLog.toArray();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ grade: Rating.Hard, sessionId: 's1', mode: 'learn' });
  });
});

const SAMPLE = `[Event "Test"]
[Color "white"]

{ Start comment } 1. e4 c6 { Caro-Kann } 2. d4 d5 3. Nc3 dxe4 (3... g6 4. Nf3 { calm }) (3... b5?! $6 4. Bd3) 4. Nxe4 Nf6 (4... Bf5 5. Ng3 Bg6 6. h4) 5. Ng5!? h6 6. Nxf7 *

[Event "Second"]
[Color "white"]

1. e4 e5 2. Nf3 *`;

describe('PGN import', () => {
  it('parses variations, comments, NAGs and multiple games', () => {
    const games = parsePgn(SAMPLE);
    expect(games).toHaveLength(2);
    expect(games[0].headers.Event).toBe('Test');
    expect(games[0].comment).toBe('Start comment');
    const e4 = games[0].children[0];
    expect(e4.san).toBe('e4');
    expect(e4.children[0].comment).toBe('Caro-Kann');
    // 3...dxe4 has two alternatives.
    const nc3 = e4.children[0].children[0].children[0].children[0];
    expect(nc3.san).toBe('Nc3');
    expect(nc3.children.map((c) => c.san)).toEqual(['dxe4', 'g6', 'b5']);
    expect(nc3.children[1].children[0].comment).toBe('calm');
    expect(nc3.children[0].children[0].children[0].children[0].san).toBe('Ng5');
  });

  it('handles glued move numbers and nested variations', () => {
    const [g] = parsePgn('1.e4 e5 (1...c5 2.Nf3 (2.c3 d5) 2...d6) 2.Nf3 *');
    expect(g.children[0].children.map((c) => c.san)).toEqual(['e5', 'c5']);
    const c5 = g.children[0].children[1];
    expect(c5.children.map((c) => c.san)).toEqual(['Nf3', 'c3']);
    expect(c5.children[0].children[0].san).toBe('d6');
    expect(c5.children[1].children[0].san).toBe('d5');
  });

  it('imports into the tree with cards only for my moves and keeps comments', async () => {
    const rep = await createRepertoire(db, 'W', 'white');
    const r = await importPgn(db, rep, SAMPLE);
    expect(r.errors).toEqual([]);
    expect(r.games).toBe(2);
    // Second game offers 1...e5 2.Nf3 — a new opponent reply and my move after it.
    const replies = await db.moves.where({ repertoireId: rep, fromFen: fenAfter('e4') }).toArray();
    expect(replies.map((m) => m.san).sort()).toEqual(['c6', 'e5']);
    // My moves: e4, d4, Nc3, (vs dxe4) Nxe4, (vs g6) Nf3, (vs b5) Bd3, Ng5, (vs Bf5) Ng3, h4, Nxf7, (vs e5) Nf3
    expect(await db.cards.where({ repertoireId: rep }).count()).toBe(11);
    const c6 = replies.find((m) => m.san === 'c6')!;
    expect(c6.comment).toBe('Caro-Kann');
    expect(c6.isMine).toBe(false);
    // Main line reply ranks above the variation.
    const at3 = await db.moves.where({ repertoireId: rep, fromFen: fenAfter('e4', 'c6', 'd4', 'd5', 'Nc3') }).toArray();
    const byName = Object.fromEntries(at3.map((m) => [m.san, m.priority]));
    expect(byName.dxe4).toBeGreaterThan(byName.g6);
    expect(byName.g6).toBeGreaterThan(byName.b5);
  });

  it('reports a conflict when the PGN gives two moves of mine in one position', async () => {
    const rep = await createRepertoire(db, 'W', 'white');
    const r = await importPgn(db, rep, '1. e4 (1. d4 d5) e5 *');
    expect(r.conflicts).toHaveLength(1);
    expect(await db.moves.where({ repertoireId: rep }).count()).toBe(2);
  });

  it('reports illegal moves without aborting', async () => {
    const rep = await createRepertoire(db, 'W', 'white');
    const r = await importPgn(db, rep, '1. e4 e5 2. Ke3 *');
    expect(r.errors).toHaveLength(1);
    expect(await db.moves.where({ repertoireId: rep }).count()).toBe(2);
  });

  it('round-trips through PGN export', async () => {
    const rep = await createRepertoire(db, 'W', 'white');
    await importPgn(db, rep, SAMPLE);
    const pgn = await exportRepertoirePgn(db, rep);
    const rep2 = await createRepertoire(db, 'W2', 'white');
    await importPgn(db, rep2, pgn);
    expect(await db.moves.where({ repertoireId: rep2 }).count()).toBe(await db.moves.where({ repertoireId: rep }).count());
    expect(await db.cards.where({ repertoireId: rep2 }).count()).toBe(11);
  });
});

describe('lines and sessions', () => {
  it('enumerates lines in teaching order and plans learn/review sessions', async () => {
    const rep = await createRepertoire(db, 'W', 'white');
    await importPgn(db, rep, SAMPLE);
    const r = (await db.repertoires.get(rep))!;
    const moves = await db.moves.where({ repertoireId: rep }).toArray();
    const lines = enumerateLines(r.rootFen, moves);
    expect(lines[0].map((m) => m.san).join(' ')).toBe('e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nf6 Ng5 h6 Nxf7');

    const learn = await planLearnLine(db, r, 3);
    expect(learn!.graded.size).toBe(3);
    expect(learn!.moves.map((m) => m.san)).toEqual(['e4', 'c6', 'd4', 'd5', 'Nc3']);

    // Learn everything, then make it all due and plan a review.
    const now = new Date('2026-01-01T10:00:00Z');
    for (const c of await db.cards.toArray()) await db.cards.put(applyGrade(c, Rating.Good, now));
    const plan = await planReview(db, [r], now.getTime() + 365 * 86400_000);
    const quizzed = plan.flatMap((p) => [...p.quiz]);
    expect(new Set(quizzed).size).toBe(quizzed.length); // each due card once
    expect(quizzed).toHaveLength(11);
  });
});

describe('JSON backup', () => {
  it('exports and restores the whole database', async () => {
    const rep = await createRepertoire(db, 'W', 'white');
    await importPgn(db, rep, SAMPLE);
    const data = JSON.parse(JSON.stringify(await exportDatabase(db)));
    const other = new TrainerDB(`test-restore-${n++}`);
    await importDatabase(other, data);
    expect(await other.moves.count()).toBe(await db.moves.count());
    expect(await other.cards.count()).toBe(11);
    await expect(importDatabase(other, { nope: 1 })).rejects.toThrow();
  });
});

describe('random practice', () => {
  it('serves only fully learned lines, quizzes every move of mine and grades none', async () => {
    const rep = await createRepertoire(db, 'W', 'white');
    await importPgn(db, rep, SAMPLE);
    const r = (await db.repertoires.get(rep))!;
    expect(await planRandomLine(db, r)).toBeNull(); // nothing learned yet

    const lines = enumerateLines(r.rootFen, await db.moves.where({ repertoireId: rep }).toArray());
    const first = lines[0];
    const now = new Date('2026-01-01T10:00:00Z');
    for (const m of first.filter((m) => m.isMine)) {
      const c = (await db.cards.get([rep, m.fromFen]))!;
      await db.cards.put(applyGrade(c, Rating.Good, now));
    }
    const before = await db.cards.toArray();
    const line = (await planRandomLine(db, r))!;
    expect(line.moves.map((m) => m.san)).toEqual(first.map((m) => m.san));
    expect(line.quiz.size).toBe(first.filter((m) => m.isMine).length);
    expect(line.graded.size).toBe(0);
    expect(await db.cards.toArray()).toEqual(before);

    // Learn everything: with a choice, the previous line is never repeated.
    for (const c of await db.cards.toArray()) await db.cards.put(applyGrade(c, Rating.Good, now));
    const avoid = first[first.length - 1].toFen;
    for (const x of [0, 0.5, 0.999]) {
      const l = (await planRandomLine(db, r, avoid, () => x))!;
      expect(l.moves[l.moves.length - 1].toFen).not.toBe(avoid);
    }
  });
});
