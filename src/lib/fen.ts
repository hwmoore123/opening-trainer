import { Chess } from 'chess.js';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/**
 * Normalize a FEN so that the same position always yields the same key:
 * keep board, side to move, castling and en passant; drop the move counters.
 * The en-passant square is kept only when an en-passant capture is actually
 * legal, so 1.e4 and other double pawn pushes don't split transpositions.
 */
export function normalizeFen(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 4) throw new Error(`Invalid FEN: ${fen}`);
  const [board, turn, castling] = parts;
  let ep = parts[3];
  if (ep !== '-') {
    const chess = new Chess(`${board} ${turn} ${castling} ${ep} 0 1`);
    const hasEp = chess.moves({ verbose: true }).some((m) => m.flags.includes('e'));
    if (!hasEp) ep = '-';
  }
  return `${board} ${turn} ${castling || '-'} ${ep}`;
}

/** Turn a normalized FEN back into a full FEN that chess.js can load. */
export function toFullFen(normFen: string): string {
  const parts = normFen.trim().split(/\s+/);
  return parts.length >= 6 ? normFen : `${parts.slice(0, 4).join(' ')} 0 1`;
}

export function sideToMove(fen: string): 'white' | 'black' {
  return fen.split(/\s+/)[1] === 'b' ? 'black' : 'white';
}

export interface PlayedMove {
  san: string;
  uci: string;
  toFen: string; // normalized
}

/** Play a SAN (or UCI) move from a FEN. Returns null if illegal. */
export function playMove(fen: string, move: string): PlayedMove | null {
  const chess = new Chess(toFullFen(fen));
  try {
    const isUci = /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move);
    const m = isUci
      ? chess.move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] ?? 'q' })
      : chess.move(move);
    return { san: m.san, uci: m.from + m.to + (m.promotion ?? ''), toFen: normalizeFen(chess.fen()) };
  } catch {
    return null;
  }
}

/** Legal destinations for chessground: Map<from, to[]>. */
export function legalDests(fen: string): Map<string, string[]> {
  const chess = new Chess(toFullFen(fen));
  const dests = new Map<string, string[]>();
  for (const m of chess.moves({ verbose: true })) {
    const list = dests.get(m.from) ?? [];
    list.push(m.to);
    dests.set(m.from, list);
  }
  return dests;
}

export function isInCheck(fen: string): boolean {
  return new Chess(toFullFen(fen)).inCheck();
}
