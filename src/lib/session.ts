import type { Card, Repertoire, TrainerDB } from './db';
import { loadLines, type Line } from './repertoire';
import { applyGrade, isDue, startOfDay, State, type Attempt, gradeAttempt } from './scheduling';
import type { Grade } from 'ts-fsrs';

export const DEFAULT_NEW_PER_DAY = 10;

export async function getSetting<T>(db: TrainerDB, key: string, fallback: T): Promise<T> {
  const row = await db.meta.get(key);
  return row ? (row.value as T) : fallback;
}

export async function setSetting(db: TrainerDB, key: string, value: unknown): Promise<void> {
  await db.meta.put({ key, value });
}

export async function newCardsIntroducedToday(db: TrainerDB, now = new Date()): Promise<number> {
  const since = startOfDay(now);
  return db.cards.filter((c) => (c.introducedAt ?? 0) >= since).count();
}

export async function newCardsRemainingToday(db: TrainerDB, now = new Date()): Promise<number> {
  const cap = await getSetting(db, 'newPerDay', DEFAULT_NEW_PER_DAY);
  return Math.max(0, cap - (await newCardsIntroducedToday(db, now)));
}

const key = (c: { repertoireId: number; fromFen: string }) => `${c.repertoireId}|${c.fromFen}`;

/** One line to play, with which of my moves are quizzed and which are graded. */
export interface PlannedLine {
  repertoire: Repertoire;
  moves: Line; // truncated after the last quizzed move
  /** fromFen of my moves that stop for input. */
  quiz: Set<string>;
  /** fromFen of quizzed moves whose result updates the schedule. */
  graded: Set<string>;
}

/**
 * Learn mode: pick the first line (in teaching order) that still has unlearned
 * cards, limited by the remaining daily cap. The returned line is shown once
 * with comments, then every move of mine on it is quizzed; only the new cards
 * are graded and enter FSRS.
 */
export async function planLearnLine(
  db: TrainerDB,
  rep: Repertoire,
  remaining: number,
  exclude: Set<string> = new Set(),
): Promise<PlannedLine | null> {
  if (remaining <= 0) return null;
  const cards = await db.cards.where({ repertoireId: rep.id! }).toArray();
  const newSet = new Set(cards.filter((c) => c.state === State.New && !exclude.has(key(c))).map((c) => c.fromFen));
  if (newSet.size === 0) return null;
  for (const line of await loadLines(db, rep)) {
    const fresh = line.filter((m) => m.isMine && newSet.has(m.fromFen));
    if (fresh.length === 0) continue;
    const take = fresh.slice(0, remaining);
    const lastFen = take[take.length - 1].fromFen;
    const cut = line.findIndex((m) => m.isMine && m.fromFen === lastFen);
    const moves = line.slice(0, cut + 1);
    return {
      repertoire: rep,
      moves,
      quiz: new Set(moves.filter((m) => m.isMine).map((m) => m.fromFen)),
      graded: new Set(take.map((m) => m.fromFen)),
    };
  }
  return null;
}

/**
 * Practice mode: a random line in which every one of my moves has already been
 * learned. All my moves are quizzed and none are graded, so practice never
 * changes the review schedule. `avoid` is the previous line's last FEN, so the
 * same line is not served twice in a row when there is a choice.
 */
export async function planRandomLine(
  db: TrainerDB,
  rep: Repertoire,
  avoid?: string,
  rand: () => number = Math.random,
): Promise<PlannedLine | null> {
  const cards = await db.cards.where({ repertoireId: rep.id! }).toArray();
  const learned = new Set(cards.filter((c) => c.state !== State.New).map((c) => c.fromFen));
  const ready = (await loadLines(db, rep)).filter((line) => {
    const mine = line.filter((m) => m.isMine);
    return mine.length > 0 && mine.every((m) => learned.has(m.fromFen));
  });
  if (ready.length === 0) return null;
  const pool = ready.length > 1 ? ready.filter((l) => l[l.length - 1].toFen !== avoid) : ready;
  const line = pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))];
  return {
    repertoire: rep,
    moves: line,
    quiz: new Set(line.filter((m) => m.isMine).map((m) => m.fromFen)),
    graded: new Set(),
  };
}

export async function countNew(db: TrainerDB, repertoireId: number): Promise<number> {
  return db.cards.where({ repertoireId }).filter((c) => c.state === State.New).count();
}

export async function countDue(db: TrainerDB, repertoireId?: number, now = Date.now()): Promise<number> {
  const coll = repertoireId === undefined ? db.cards.toCollection() : db.cards.where({ repertoireId });
  return coll.filter((c) => isDue(c, now)).count();
}

/**
 * Review mode: group due cards by line. Each planned line is walked from the
 * root, auto-playing everything except the due cards on it, and stops after the
 * last due card. Each due card is quizzed once (in the first line that reaches it).
 */
export async function planReview(db: TrainerDB, reps: Repertoire[], now = Date.now()): Promise<PlannedLine[]> {
  const plan: PlannedLine[] = [];
  for (const rep of reps) {
    const due = new Set(
      (await db.cards.where({ repertoireId: rep.id! }).toArray()).filter((c) => isDue(c, now)).map((c) => c.fromFen),
    );
    if (due.size === 0) continue;
    const covered = new Set<string>();
    for (const line of await loadLines(db, rep)) {
      const here = line.filter((m) => m.isMine && due.has(m.fromFen) && !covered.has(m.fromFen));
      if (here.length === 0) continue;
      here.forEach((m) => covered.add(m.fromFen));
      const lastFen = here[here.length - 1].fromFen;
      const cut = line.findIndex((m) => m.isMine && m.fromFen === lastFen);
      const fens = new Set(here.map((m) => m.fromFen));
      plan.push({ repertoire: rep, moves: line.slice(0, cut + 1), quiz: fens, graded: new Set(fens) });
    }
  }
  return plan;
}

/** A line that reaches the given card, for retrying an Again card later in the session. */
export async function planRetry(db: TrainerDB, rep: Repertoire, fromFen: string): Promise<PlannedLine | null> {
  for (const line of await loadLines(db, rep)) {
    const cut = line.findIndex((m) => m.isMine && m.fromFen === fromFen);
    if (cut >= 0) {
      const s = new Set([fromFen]);
      return { repertoire: rep, moves: line.slice(0, cut + 1), quiz: s, graded: new Set(s) };
    }
  }
  return null;
}

/** Grade one card from a board attempt, persist it and log the review. */
export async function recordAttempt(
  db: TrainerDB,
  repertoireId: number,
  fromFen: string,
  attempt: Attempt,
  sessionId: string,
  mode: 'learn' | 'review',
  easyMs?: number,
  now = new Date(),
): Promise<{ grade: Grade; card: Card } | null> {
  const card = await db.cards.get([repertoireId, fromFen]);
  if (!card) return null;
  const grade = gradeAttempt(attempt, easyMs);
  const next = applyGrade(card, grade, now);
  await db.transaction('rw', db.cards, db.reviewLog, async () => {
    await db.cards.put(next);
    await db.reviewLog.add({
      repertoireId,
      fromFen,
      grade,
      timeMs: Math.round(attempt.timeMs),
      reviewedAt: now.getTime(),
      sessionId,
      mode,
    });
  });
  return { grade, card: next };
}
