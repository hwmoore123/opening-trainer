import { useEffect, useRef } from 'react';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Key } from 'chessground/types';
import type { DrawShape } from 'chessground/draw';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import { isInCheck, legalDests, sideToMove, toFullFen } from '../lib/fen';
import type { Color } from '../lib/db';

export interface Arrow {
  uci: string;
  brush?: 'green' | 'red' | 'blue' | 'yellow';
}

interface Props {
  fen: string; // normalized or full
  orientation: Color;
  /** Which side may move on the board; null = view only. */
  movable: Color | 'both' | null;
  lastMove?: string; // uci
  arrows?: Arrow[];
  onMove?: (uci: string) => void;
  /** Bump to force the board back to `fen` (e.g. after a rejected move). */
  syncKey?: number;
}

export function Board({ fen, orientation, movable, lastMove, arrows, onMove, syncKey }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const api = useRef<Api | null>(null);
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;

  useEffect(() => {
    api.current = Chessground(el.current!, {
      animation: { duration: 150 },
      premovable: { enabled: false },
      draggable: { showGhost: true },
      highlight: { lastMove: true, check: true },
    });
    return () => api.current?.destroy();
  }, []);

  useEffect(() => {
    const turn = sideToMove(fen);
    const canMove = movable === 'both' || movable === turn;
    api.current?.set({
      fen: toFullFen(fen).split(' ')[0],
      orientation,
      turnColor: turn,
      check: isInCheck(fen),
      lastMove: lastMove ? ([lastMove.slice(0, 2), lastMove.slice(2, 4)] as Key[]) : undefined,
      movable: {
        free: false,
        color: canMove ? turn : undefined,
        dests: canMove ? (legalDests(fen) as Map<Key, Key[]>) : new Map(),
        showDests: true,
        events: {
          after: (orig: Key, dest: Key) => {
            // Auto-promote to queen; underpromotion in openings is rare enough to ignore.
            const piece = api.current?.state.pieces.get(dest);
            const promo = piece?.role === 'pawn' && (dest[1] === '8' || dest[1] === '1') ? 'q' : '';
            onMoveRef.current?.(orig + dest + promo);
          },
        },
      },
    });
  }, [fen, orientation, movable, lastMove, syncKey]);

  useEffect(() => {
    const shapes: DrawShape[] = (arrows ?? []).map((a) => ({
      orig: a.uci.slice(0, 2) as Key,
      dest: a.uci.slice(2, 4) as Key,
      brush: a.brush ?? 'green',
    }));
    api.current?.setAutoShapes(shapes);
  }, [arrows, fen, syncKey]);

  return <div className="board-wrap"><div ref={el} className="board" /></div>;
}
