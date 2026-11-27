import 'fake-indexeddb/auto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TrainerDB } from './db';
import { seedFromPgn } from './seed';

describe('bundled openings in /data', () => {
  for (const file of readdirSync('data').filter((f) => f.endsWith('.pgn'))) {
    it(`${file} imports with no illegal moves or conflicts`, async () => {
      const db = new TrainerDB(`seed-${file}`);
      const r = await seedFromPgn(db, file, readFileSync(`data/${file}`, 'utf8'));
      expect(r.result.errors).toEqual([]);
      expect(r.result.conflicts).toEqual([]);
      expect(await db.cards.count()).toBeGreaterThan(0);
      console.log(file, '→', r.repertoire, 'moves', r.result.movesAdded, 'cards', await db.cards.count());
    });
  }
});
