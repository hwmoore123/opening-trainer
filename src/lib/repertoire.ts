import type { Card, Color, Move, Repertoire, TrainerDB } from './db';
import { START_FEN, normalizeFen, playMove, sideToMove } from './fen';
import { newCardState } from './scheduling';
import { parsePgn, linesToPgn, type ExportNode, type PgnNode } from './pgn';

export async function createRepertoire(
  db: TrainerDB,
  name: string,
  color: Color,
  rootFen: string = START_FEN,
): Promise<number> {
  const fen = normalizeFen(rootFen);
  return db.transaction('rw', db.repertoires, db.positions, async () => {
    const id = await db.repertoires.add({ name, color, rootFen: fen, createdAt: Date.now() });
    await db.positions.put({ repertoireId: id, fen });
    return id;
  });
}

export class MoveConflictError extends Error {
  existing: Move;
  constructor(existing: Move, attempted: string) {
    super(`This position already has your move ${existing.san}; cannot also store ${attempted}.`);
    this.existing = existing;
  }
}

export interface AddMoveOptions {
  comment?: string;
  priority?: number;
  /** If the position already has a different move of mine: 'error' (default) or 'replace'. */
  onConflict?: 'error' | 'replace' | 'skip';
}

/**
 * Add a move to the repertoire tree. Positions are keyed by normalized FEN, so a
 * move that reaches an existing position simply links to it (transposition).
 * Returns the move (existing or newly created), or null if skipped due to a conflict.
 */
export async function addMove(
  db: TrainerDB,
  repertoireId: number,
  fromFen: string,
  sanOrUci: string,
  opts: AddMoveOptions = {},
): Promise<Move | null> {
  const rep = await db.repertoires.get(repertoireId);
  if (!rep) throw new Error(`No repertoire ${repertoireId}`);
  const from = normalizeFen(fromFen);
  const played = playMove(from, sanOrUci);
  if (!played) throw new Error(`Illegal move ${sanOrUci} in ${from}`);
  const isMine = sideToMove(from) === rep.color;

  return db.transaction('rw', [db.repertoires, db.positions, db.moves, db.cards], async () => {
    const siblings = await db.moves.where({ repertoireId, fromFen: from }).toArray();
    const same = siblings.find((m) => m.uci === played.uci);
    if (same) {
      if (opts.comment && !same.comment) {
        same.comment = opts.comment;
        await db.moves.put(same);
      }
      return same;
    }
    if (isMine) {
      const existing = siblings.find((m) => m.isMine);
      if (existing) {
        if (opts.onConflict === 'skip') return null;
        if (opts.onConflict !== 'replace') throw new MoveConflictError(existing, played.san);
        await deleteMoveInner(db, existing.id!);
      }
    }
    if (!(await db.positions.get([repertoireId, from]))) {
      await db.positions.put({ repertoireId, fen: from });
    }
    if (!(await db.positions.get([repertoireId, played.toFen]))) {
      await db.positions.put({ repertoireId, fen: played.toFen });
    }
    const move: Move = {
      repertoireId,
      fromFen: from,
      toFen: played.toFen,
      san: played.san,
      uci: played.uci,
      isMine,
      priority: opts.priority ?? (isMine ? 0 : 100 - siblings.length),
      comment: opts.comment,
    };
    move.id = await db.moves.add(move);
    if (isMine) {
      const card: Card = { repertoireId, fromFen: from, moveId: move.id, ...newCardState() };
      await db.cards.put(card);
    }
    return move;
  });
}

export async function setMoveComment(db: TrainerDB, moveId: number, comment: string): Promise<void> {
  await db.moves.update(moveId, { comment: comment.trim() || undefined });
}

export async function setMovePriority(db: TrainerDB, moveId: number, priority: number): Promise<void> {
  await db.moves.update(moveId, { priority });
}

/**
 * Delete a move. Positions (and their moves and cards) that are no longer
 * reachable from the root by any other path are deleted too.
 */
export async function deleteMove(db: TrainerDB, moveId: number): Promise<void> {
  await db.transaction('rw', [db.repertoires, db.positions, db.moves, db.cards], () =>
    deleteMoveInner(db, moveId),
  );
}

async function deleteMoveInner(db: TrainerDB, moveId: number): Promise<void> {
  const move = await db.moves.get(moveId);
  if (!move) return;
  const rep = await db.repertoires.get(move.repertoireId);
  if (!rep) return;
  await db.moves.delete(moveId);
  if (move.isMine) await db.cards.delete([move.repertoireId, move.fromFen]);

  // Garbage-collect unreachable positions.
  const allMoves = await db.moves.where({ repertoireId: rep.id! }).toArray();
  const byFrom = groupBy(allMoves, (m) => m.fromFen);
  const reachable = new Set<string>([rep.rootFen]);
  const stack = [rep.rootFen];
  while (stack.length) {
    const fen = stack.pop()!;
    for (const m of byFrom.get(fen) ?? []) {
      if (!reachable.has(m.toFen)) {
        reachable.add(m.toFen);
        stack.push(m.toFen);
      }
    }
  }
  const deadMoves = allMoves.filter((m) => !reachable.has(m.fromFen));
  await db.moves.bulkDelete(deadMoves.map((m) => m.id!));
  const positions = await db.positions.where({ repertoireId: rep.id! }).toArray();
  const deadPos = positions.filter((p) => !reachable.has(p.fen)).map((p) => [p.repertoireId, p.fen] as [number, string]);
  await db.positions.bulkDelete(deadPos);
  await db.cards.bulkDelete(deadPos);
}

export async function deleteRepertoire(db: TrainerDB, repertoireId: number): Promise<void> {
  await db.transaction('rw', [db.repertoires, db.positions, db.moves, db.cards, db.reviewLog], async () => {
    await db.repertoires.delete(repertoireId);
    await db.positions.where({ repertoireId }).delete();
    await db.moves.where({ repertoireId }).delete();
    await db.cards.where({ repertoireId }).delete();
    await db.reviewLog.filter((l) => l.repertoireId === repertoireId).delete();
  });
}

export async function getChildren(db: TrainerDB, repertoireId: number, fen: string): Promise<Move[]> {
  const moves = await db.moves.where({ repertoireId, fromFen: fen }).toArray();
  return sortMoves(moves);
}

export function sortMoves(moves: Move[]): Move[] {
  return [...moves].sort((a, b) => Number(b.isMine) - Number(a.isMine) || b.priority - a.priority || a.id! - b.id!);
}

export function groupBy<T, K>(items: T[], key: (t: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const it of items) {
    const k = key(it);
    const list = map.get(k);
    if (list) list.push(it);
    else map.set(k, [it]);
  }
  return map;
}

// ---------------------------------------------------------------- PGN import

export interface ImportResult {
  games: number;
  movesAdded: number;
  /** Positions where the PGN offered a second move of mine; the first one was kept. */
  conflicts: string[];
  errors: string[];
}

export async function importPgn(db: TrainerDB, repertoireId: number, pgnText: string): Promise<ImportResult> {
  const rep = await db.repertoires.get(repertoireId);
  if (!rep) throw new Error(`No repertoire ${repertoireId}`);
  const result: ImportResult = { games: 0, movesAdded: 0, conflicts: [], errors: [] };
  const before = await db.moves.where({ repertoireId }).count();

  for (const game of parsePgn(pgnText)) {
    result.games++;
    const startFen = normalizeFen(game.headers.FEN ?? START_FEN);
    if (startFen !== rep.rootFen) {
      // A PGN from a custom position must start somewhere already in the tree.
      const known = await db.positions.get([repertoireId, startFen]);
      if (!known) {
        result.errors.push(`Game ${result.games}: start FEN is not in this repertoire; skipped.`);
        continue;
      }
    }
    if (game.comment) {
      const pos = await db.positions.get([repertoireId, startFen]);
      if (pos && !pos.comment) await db.positions.update([repertoireId, startFen], { comment: game.comment });
    }
    await walk(db, repertoireId, startFen, game.children, result, 1);
  }
  result.movesAdded = (await db.moves.where({ repertoireId }).count()) - before;
  return result;
}

async function walk(
  db: TrainerDB,
  repertoireId: number,
  fen: string,
  nodes: PgnNode[],
  result: ImportResult,
  ply: number,
): Promise<void> {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    let move: Move | null;
    try {
      move = await addMove(db, repertoireId, fen, node.san, {
        comment: node.comment,
        priority: 100 - i,
        onConflict: 'skip',
      });
    } catch (e) {
      result.errors.push(`Ply ${ply} ${node.san}: ${(e as Error).message}`);
      continue;
    }
    if (!move) {
      const existing = (await db.moves.where({ repertoireId, fromFen: fen }).toArray()).find((m) => m.isMine);
      result.conflicts.push(`Ply ${ply}: kept ${existing?.san}, ignored ${node.san} (and the moves after it)`);
      continue;
    }
    await walk(db, repertoireId, move.toFen, node.children, result, ply + 1);
  }
}

/** Export one repertoire as a PGN with variations and comments. */
export async function exportRepertoirePgn(db: TrainerDB, repertoireId: number): Promise<string> {
  const rep = await db.repertoires.get(repertoireId);
  if (!rep) throw new Error(`No repertoire ${repertoireId}`);
  const moves = await db.moves.where({ repertoireId }).toArray();
  const byFrom = groupBy(moves, (m) => m.fromFen);
  const visited = new Set<string>();
  const build = (fen: string): ExportNode[] => {
    if (visited.has(fen)) return []; // transposition: already written elsewhere
    visited.add(fen);
    return sortMoves(byFrom.get(fen) ?? []).map((m) => ({ san: m.san, comment: m.comment, children: build(m.toFen) }));
  };
  const headers: Record<string, string> = { Event: rep.name, Repertoire: rep.name, Color: rep.color };
  if (rep.rootFen !== normalizeFen(START_FEN)) {
    headers.SetUp = '1';
    headers.FEN = `${rep.rootFen} 0 1`;
  }
  return linesToPgn(headers, build(rep.rootFen), sideToMove(rep.rootFen) === 'white');
}

// ---------------------------------------------------------------- Lines

export type Line = Move[];

/**
 * Enumerate every line (root → leaf) in teaching order: my move first, then
 * opponent replies by priority. A transposition into a position already
 * expanded earlier ends the line there, so shared subtrees are taught once.
 */
export function enumerateLines(rootFen: string, moves: Move[]): Line[] {
  const byFrom = groupBy(moves, (m) => m.fromFen);
  for (const [k, v] of byFrom) byFrom.set(k, sortMoves(v));
  const lines: Line[] = [];
  const expanded = new Set<string>();
  const dfs = (fen: string, path: Move[], onPath: Set<string>) => {
    const children = (byFrom.get(fen) ?? []).filter((m) => !onPath.has(m.toFen));
    if (children.length === 0 || expanded.has(fen)) {
      if (path.length) lines.push(path);
      return;
    }
    expanded.add(fen);
    for (const m of children) {
      onPath.add(m.toFen);
      dfs(m.toFen, [...path, m], onPath);
      onPath.delete(m.toFen);
    }
  };
  dfs(rootFen, [], new Set([rootFen]));
  return lines;
}

export async function loadLines(db: TrainerDB, rep: Repertoire): Promise<Line[]> {
  const moves = await db.moves.where({ repertoireId: rep.id! }).toArray();
  return enumerateLines(rep.rootFen, moves);
}

export type { Repertoire };
