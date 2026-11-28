import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TrainerDB } from './db';
import { normalizeFen, playMove, START_FEN } from './fen';
import { seedFromPgn } from './seed';
import { recordAttempt } from './session';
import { State } from './scheduling';

const OLD = `[Color "white"]
[Repertoire "White"]

1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 (4... Bf5 5. Ng3) 5. Ng5 h6 6. Nxf7 *`;

// A newer version of the same file: same lines plus new replies and a deeper line.
const NEW = `[Color "white"]
[Repertoire "White"]

1. e4 c6 2. d4 d5 3. Nc3 dxe4 (3... e6 4. e5) 4. Nxe4 Nf6 (4... Bf5 5. Ng3 Bg6 6. h4) (4... Nd7 5. Nf3)
5. Ng5 { new comment } h6 6. Nxf7 Kxf7 7. Nf3 *`;

const fenAfter = (...sans: string[]) => {
  let fen = normalizeFen(START_FEN);
  for (const s of sans) fen = playMove(fen, s)!.toFen;
  return fen;
};

describe('updating a bundled opening in an existing database', () => {
  it('adds new moves and cards without touching review progress', async () => {
    const db = new TrainerDB('merge-test');
    await seedFromPgn(db, 'alien-gambit.pgn', OLD);
    const repId = (await db.repertoires.toArray())[0].id!;
    const before = await db.cards.count();
    expect(before).toBe(7); // e4 d4 Nc3 Nxe4 Ng5 Nxf7 Ng3

    // Review a few cards so they carry FSRS state.
    const reviewed = [fenAfter(), fenAfter('e4', 'c6'), fenAfter('e4', 'c6', 'd4', 'd5', 'Nc3', 'dxe4', 'Nxe4', 'Nf6')];
    for (const fen of reviewed) {
      await recordAttempt(db, repId, fen, { misses: 0, usedHint: false, timeMs: 5000 }, 's', 'learn');
    }
    const snapshot = new Map((await db.cards.toArray()).map((c) => [c.fromFen, { ...c }]));

    await seedFromPgn(db, 'alien-gambit.pgn', NEW);

    // Still one repertoire; every old card is unchanged, including FSRS fields.
    expect(await db.repertoires.count()).toBe(1);
    for (const [fen, old] of snapshot) expect(await db.cards.get([repId, fen])).toEqual(old);
    for (const fen of reviewed) expect((await db.cards.get([repId, fen]))!.state).not.toBe(State.New);
    expect(await db.reviewLog.count()).toBe(3);

    // New cards: e5 (vs 3...e6), h4 (vs 4...Bf5 5.Ng3 Bg6), Nf3 (vs 4...Nd7), Nf3 (move 7).
    const after = await db.cards.toArray();
    expect(after.length).toBe(before + 4);
    expect(after.filter((c) => !snapshot.has(c.fromFen)).every((c) => c.state === State.New)).toBe(true);
  });

  it('upgrades the real v1 Alien Gambit file to the current one without conflicts or lost progress', async () => {
    const v1 = readFileSync(new URL('./__fixtures__/alien-gambit-v1.pgn', import.meta.url), 'utf8');
    const current = readFileSync(new URL('../../data/alien-gambit.pgn', import.meta.url), 'utf8');
    const db = new TrainerDB('merge-real');
    await seedFromPgn(db, 'alien-gambit.pgn', v1);
    const repId = (await db.repertoires.toArray())[0].id!;
    const v1Cards = await db.cards.toArray();

    // Study every v1 card once, so all of them carry review state.
    for (const c of v1Cards) {
      await recordAttempt(db, repId, c.fromFen, { misses: 0, usedHint: false, timeMs: 4000 }, 's', 'learn');
    }
    const snapshot = new Map((await db.cards.toArray()).map((c) => [c.fromFen, { ...c }]));

    const report = await seedFromPgn(db, 'alien-gambit.pgn', current);
    expect(report.result.errors).toEqual([]);
    expect(report.result.conflicts).toEqual([]);
    for (const [fen, old] of snapshot) expect(await db.cards.get([repId, fen])).toEqual(old);
    expect(await db.reviewLog.count()).toBe(v1Cards.length);

    // A fresh database gets exactly the current file's cards; the upgraded one has those plus
    // any v1 cards the new file no longer lists (imports only ever add).
    const fresh = new TrainerDB('merge-real-fresh');
    await seedFromPgn(fresh, 'alien-gambit.pgn', current);
    const freshFens = new Set((await fresh.cards.toArray()).map((c) => c.fromFen));
    const upgradedFens = new Set((await db.cards.toArray()).map((c) => c.fromFen));
    for (const f of freshFens) expect(upgradedFens.has(f)).toBe(true);
    expect(freshFens.size).toBeGreaterThan(v1Cards.length);
  });
});
