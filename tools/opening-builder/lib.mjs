// Shared helpers for the opening-builder scripts (Node 22.18+ / 24, which run .ts imports natively).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const OPENINGS = join(ROOT, 'tools/opening-builder/openings');

/** Load an opening's config.json plus derived values. */
export function loadOpening(name) {
  if (!name) throw new Error('usage: <script> <opening-name>   (a folder in tools/opening-builder/openings)');
  const dir = join(OPENINGS, name);
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  const mine = config.color === 'black' ? 'b' : 'w';
  // Ply index of your last move: White's Nth move is ply 2N-2, Black's is 2N-1. Crawl stops after it.
  const maxPly = mine === 'w' ? 2 * config.throughMove - 1 : 2 * config.throughMove;
  return { name, dir, config, mine, maxPly, file: (f) => join(dir, f) };
}

export const readJson = (path, fallback) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    if (fallback !== undefined && e.code === 'ENOENT') return fallback;
    throw e;
  }
};

// The explorer reports castling as king-takes-rook (e1h1); chess.js wants e1g1.
const CASTLE = { e1h1: 'e1g1', e1a1: 'e1c1', e8h8: 'e8g8', e8a8: 'e8c8' };
export function fixCastle(chess, uci) {
  const p = chess.get(uci.slice(0, 2));
  return p && p.type === 'k' && CASTLE[uci] ? CASTLE[uci] : uci;
}
export function play(chess, uci) {
  const u = fixCastle(chess, uci);
  return chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
}
/** Board after a comma-separated UCI path. */
export function boardAt(path) {
  const c = new Chess();
  for (const u of path ? path.split(',') : []) play(c, u);
  return c;
}
export const extend = (path, uci) => (path ? path + ',' + uci : uci);
