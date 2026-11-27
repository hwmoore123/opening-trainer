import Dexie, { type Table } from 'dexie';

export type Color = 'white' | 'black';

export interface Repertoire {
  id?: number;
  name: string;
  color: Color;
  rootFen: string; // normalized
  createdAt: number;
}

export interface Position {
  repertoireId: number;
  fen: string; // normalized FEN (no move counters)
  comment?: string;
  tags?: string[];
}

export interface Move {
  id?: number;
  repertoireId: number;
  fromFen: string;
  toFen: string;
  san: string;
  uci: string;
  isMine: boolean;
  /** Higher = taught first (opponent replies). */
  priority: number;
  comment?: string;
  arrows?: string[]; // e.g. "e2e4" or "Ge2e4" (color prefix G/R/Y/B)
  tags?: string[];
}

export interface Card {
  repertoireId: number;
  fromFen: string;
  moveId: number;
  // FSRS state (mirrors ts-fsrs Card)
  due: number;
  stability: number;
  difficulty: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  state: number; // ts-fsrs State: 0 New, 1 Learning, 2 Review, 3 Relearning
  lastReview?: number;
  introducedAt?: number; // when first learned (for the daily new-card cap)
}

export interface ReviewLog {
  id?: number;
  repertoireId: number;
  fromFen: string; // card id is [repertoireId, fromFen]
  grade: number; // ts-fsrs Rating: 1 Again, 2 Hard, 3 Good, 4 Easy
  timeMs: number;
  reviewedAt: number;
  sessionId: string;
  mode: 'learn' | 'review';
}

export interface Meta {
  key: string;
  value: unknown;
}

export class TrainerDB extends Dexie {
  repertoires!: Table<Repertoire, number>;
  positions!: Table<Position, [number, string]>;
  moves!: Table<Move, number>;
  cards!: Table<Card, [number, string]>;
  reviewLog!: Table<ReviewLog, number>;
  meta!: Table<Meta, string>;

  constructor(name = 'opening-trainer') {
    super(name);
    this.version(1).stores({
      repertoires: '++id, color',
      positions: '[repertoireId+fen], repertoireId',
      moves: '++id, repertoireId, [repertoireId+fromFen], [repertoireId+toFen]',
      cards: '[repertoireId+fromFen], repertoireId, due, moveId',
      reviewLog: '++id, [repertoireId+fromFen], reviewedAt, sessionId',
      meta: 'key',
    });
  }
}

export const db = new TrainerDB();

export const TABLES = ['repertoires', 'positions', 'moves', 'cards', 'reviewLog', 'meta'] as const;
