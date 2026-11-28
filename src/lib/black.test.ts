import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TrainerDB } from './db';
import { seedFromPgn } from './seed';
import { planLearnLine, planRandomLine, planReview, recordAttempt } from './session';
import { sideToMove } from './fen';

const CARO = `[Color "black"]
[Repertoire "Caro-Kann"]

1. e4 c6 2. d4 d5 3. Nc3 (3. e5 Bf5 4. Nf3 e6) 3... dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 *`;

const blackToMove = (fen: string) => sideToMove(fen) === 'black';

describe('Black repertoires', () => {
  it('seed as a black repertoire whose cards are only Black moves', async () => {
    const db = new TrainerDB('black-seed');
    const r = await seedFromPgn(db, 'caro.pgn', CARO);
    expect(r.result.errors).toEqual([]);
    expect(r.result.conflicts).toEqual([]);
    const reps = await db.repertoires.toArray();
    expect(reps.map((x) => [x.name, x.color])).toEqual([['Caro-Kann', 'black']]);
    const cards = await db.cards.toArray();
    expect(cards.length).toBe(7); // c6 d5 dxe4 Bf5 Bg6 | Bf5 e6
    expect(cards.every((c) => blackToMove(c.fromFen))).toBe(true);
    const moves = await db.moves.toArray();
    for (const m of moves) expect(m.isMine).toBe(blackToMove(m.fromFen));
  });

  it('Learn, Review and Random quiz only Black moves, and every line starts with White', async () => {
    const db = new TrainerDB('black-modes');
    await seedFromPgn(db, 'caro.pgn', CARO);
    const rep = (await db.repertoires.toArray())[0];

    const learn = (await planLearnLine(db, rep, 100))!;
    expect(learn.moves[0].san).toBe('e4');
    expect(learn.moves[0].isMine).toBe(false);
    expect([...learn.quiz].every(blackToMove)).toBe(true);
    expect([...learn.graded].every(blackToMove)).toBe(true);

    // Nothing learned yet, so Random has nothing to offer.
    expect(await planRandomLine(db, rep)).toBeNull();

    // Learn every card, then Random and Review work on Black lines.
    for (const c of await db.cards.toArray()) {
      await recordAttempt(db, rep.id!, c.fromFen, { misses: 0, usedHint: false, timeMs: 4000 }, 's', 'learn');
    }
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const rnd = (await planRandomLine(db, rep, undefined, () => (i % 10) / 10))!;
      expect(rnd.moves[0].san).toBe('e4');
      expect(rnd.graded.size).toBe(0);
      expect(rnd.quiz.size).toBeGreaterThan(0);
      expect([...rnd.quiz].every(blackToMove)).toBe(true);
      seen.add(rnd.moves.map((m) => m.san).join(' '));
    }
    expect(seen.size).toBe(2); // both lines get served

    const later = Date.now() + 365 * 86400_000;
    const review = await planReview(db, [rep], later);
    expect(review.length).toBeGreaterThan(0);
    for (const l of review) expect([...l.quiz].every(blackToMove)).toBe(true);
  });

  it('bundled Black files seed next to the White repertoire', async () => {
    const db = new TrainerDB('black-bundled');
    for (const f of ['alien-gambit.pgn', 'caro-kann.pgn', 'slav.pgn']) {
      await seedFromPgn(db, f, readFileSync(`data/${f}`, 'utf8'));
    }
    const reps = (await db.repertoires.toArray()).map((r) => [r.name, r.color]).sort();
    expect(reps).toEqual([['Alien Gambit', 'white'], ['Caro-Kann', 'black'], ['Slav', 'black']]);
  });
});

describe('renaming a bundled repertoire', () => {
  it('renames the old repertoire in place and keeps its progress', async () => {
    const db = new TrainerDB('rename');
    const v1 = readFileSync(new URL('./__fixtures__/alien-gambit-v1.pgn', import.meta.url), 'utf8');
    await seedFromPgn(db, 'alien-gambit.pgn', v1); // [Repertoire "White"]
    const before = (await db.repertoires.toArray())[0];
    expect(before.name).toBe('White');
    const card = (await db.cards.toArray())[0];
    await recordAttempt(db, before.id!, card.fromFen, { misses: 0, usedHint: false, timeMs: 4000 }, 's', 'learn');
    const studied = await db.cards.get([before.id!, card.fromFen]);

    await seedFromPgn(db, 'alien-gambit.pgn', readFileSync('data/alien-gambit.pgn', 'utf8'));
    const reps = await db.repertoires.toArray();
    expect(reps.map((r) => [r.id, r.name])).toEqual([[before.id, 'Alien Gambit']]);
    expect(await db.cards.get([before.id!, card.fromFen])).toEqual(studied);
    expect(await db.reviewLog.count()).toBe(1);
  });
});
