import { createEmptyCard, fsrs, Rating, State, type Card as FsrsCard, type Grade } from 'ts-fsrs';
import type { Card } from './db';

export { Rating, State };

const scheduler = fsrs({ enable_fuzz: true });

export const DEFAULT_EASY_MS = 3000;

export interface Attempt {
  /** Wrong moves played before the correct one. */
  misses: number;
  usedHint: boolean;
  /** Time from when the position was shown until the correct move. */
  timeMs: number;
}

/**
 * Board result → FSRS grade:
 *  first try and under the threshold = Easy, first try = Good,
 *  right after one miss = Hard, two or more misses or a hint = Again.
 */
export function gradeAttempt(a: Attempt, easyMs = DEFAULT_EASY_MS): Grade {
  if (a.usedHint || a.misses >= 2) return Rating.Again;
  if (a.misses === 1) return Rating.Hard;
  return a.timeMs < easyMs ? Rating.Easy : Rating.Good;
}

export function newCardState(now = new Date()): Omit<Card, 'repertoireId' | 'fromFen' | 'moveId'> {
  return fromFsrs(createEmptyCard(now));
}

function toFsrs(c: Card): FsrsCard {
  return {
    due: new Date(c.due),
    stability: c.stability,
    difficulty: c.difficulty,
    scheduled_days: c.scheduledDays,
    learning_steps: c.learningSteps,
    reps: c.reps,
    lapses: c.lapses,
    state: c.state as State,
    last_review: c.lastReview ? new Date(c.lastReview) : undefined,
  };
}

function fromFsrs(f: FsrsCard): Omit<Card, 'repertoireId' | 'fromFen' | 'moveId'> {
  return {
    due: f.due.getTime(),
    stability: f.stability,
    difficulty: f.difficulty,
    scheduledDays: f.scheduled_days,
    learningSteps: f.learning_steps,
    reps: f.reps,
    lapses: f.lapses,
    state: f.state,
    lastReview: f.last_review?.getTime(),
  };
}

/** Apply a grade to a card and return the updated card (pure). */
export function applyGrade(card: Card, grade: Grade, now = new Date()): Card {
  const next = scheduler.next(toFsrs(card), now, grade).card;
  return {
    ...card,
    ...fromFsrs(next),
    introducedAt: card.introducedAt ?? (card.state === State.New ? now.getTime() : undefined),
  };
}

export function isDue(card: Card, now = Date.now()): boolean {
  return card.state !== State.New && card.due <= now;
}

export function startOfDay(now = new Date()): number {
  const d = new Date(now);
  d.setHours(4, 0, 0, 0); // day rolls over at 4am local, like Anki
  if (d.getTime() > now.getTime()) d.setDate(d.getDate() - 1);
  return d.getTime();
}

export function gradeName(g: number): string {
  return ({ 1: 'Again', 2: 'Hard', 3: 'Good', 4: 'Easy' } as Record<number, string>)[g] ?? String(g);
}
