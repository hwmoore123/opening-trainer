import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Board, type Arrow } from './Board';
import { db } from '../lib/db';
import { playMove } from '../lib/fen';
import { planRetry, recordAttempt, type PlannedLine } from '../lib/session';
import { DEFAULT_EASY_MS, gradeName, Rating } from '../lib/scheduling';
import { getSetting } from '../lib/session';

interface Props {
  mode: 'learn' | 'review' | 'random';
  /** Supplies the next line to play; null when the session has nothing left. */
  nextLine: () => Promise<PlannedLine | null>;
  onExit: () => void;
}

type Phase = 'loading' | 'watch' | 'play' | 'lineDone' | 'finished';

interface Retry {
  line: PlannedLine;
  notBefore: number; // linesCompleted count after which it may be shown
}

interface Feedback {
  kind: 'ok' | 'bad' | 'info';
  text: string;
}

const OPP_DELAY = 550;
const OWN_DELAY = 350;

export function Trainer({ mode, nextLine, onExit }: Props) {
  const sessionId = useMemo(() => crypto.randomUUID(), []);
  const [line, setLine] = useState<PlannedLine | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [ply, setPly] = useState(0); // number of moves of the line already on the board
  const [syncKey, setSyncKey] = useState(0);
  const [arrows, setArrows] = useState<Arrow[]>([]);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [stats, setStats] = useState({ graded: 0, again: 0, lines: 0 });
  const [easyMs, setEasyMs] = useState(DEFAULT_EASY_MS);
  const attempt = useRef({ misses: 0, usedHint: false, shownAt: 0 });
  const retries = useRef<Retry[]>([]);
  const isRetry = useRef(false);
  const linesDone = useRef(0);
  const gradedThisLine = useRef(new Set<string>());

  useEffect(() => {
    getSetting(db, 'easyMs', DEFAULT_EASY_MS).then(setEasyMs);
  }, []);

  const startLine = useCallback(
    (l: PlannedLine, retry: boolean) => {
      setLine(l);
      isRetry.current = retry;
      gradedThisLine.current = new Set();
      setPly(0);
      setArrows([]);
      setFeedback(retry ? { kind: 'info', text: 'Retrying a move you missed earlier.' } : null);
      setPhase(mode === 'learn' && !retry ? 'watch' : 'play');
    },
    [mode],
  );

  const loadNext = useCallback(async () => {
    setPhase('loading');
    const ready = retries.current.findIndex((r) => r.notBefore <= linesDone.current);
    if (ready >= 0) {
      const [r] = retries.current.splice(ready, 1);
      return startLine(r.line, true);
    }
    const l = await nextLine();
    if (l) return startLine(l, false);
    if (retries.current.length) {
      const r = retries.current.shift()!;
      return startLine(r.line, true);
    }
    setLine(null);
    setPly(0);
    setPhase('finished');
  }, [nextLine, startLine]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice in dev
    started.current = true;
    loadNext();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rep = line?.repertoire;
  const moves = line?.moves ?? [];
  const fen = ply > 0 && moves[ply - 1] ? moves[ply - 1].toFen : (moves[0]?.fromFen ?? rep?.rootFen ?? '');
  const current = moves[ply];
  const lastMove = moves[ply - 1]?.uci;
  const awaitingUser = phase === 'play' && !!current && current.isMine && !!line?.quiz.has(current.fromFen);

  // Auto-play opponent moves and my non-quizzed moves; detect end of line.
  useEffect(() => {
    if (phase !== 'play' || !line) return;
    if (ply >= moves.length) {
      linesDone.current++;
      setStats((s) => ({ ...s, lines: s.lines + 1 }));
      setPhase('lineDone');
      return;
    }
    if (awaitingUser) {
      attempt.current = { misses: 0, usedHint: false, shownAt: performance.now() };
      return;
    }
    const t = setTimeout(() => setPly((p) => p + 1), current.isMine ? OWN_DELAY : OPP_DELAY);
    return () => clearTimeout(t);
  }, [phase, ply, line, awaitingUser, moves.length, current, loadNext]);

  useEffect(() => {
    if (phase !== 'lineDone') return;
    const t = setTimeout(loadNext, 900);
    return () => clearTimeout(t);
  }, [phase, loadNext]);

  const onUserMove = useCallback(
    async (uci: string) => {
      if (!awaitingUser || !line || !current) return;
      const played = playMove(fen, uci);
      const correct = played && played.toFen === current.toFen;
      if (!correct) {
        attempt.current.misses++;
        setSyncKey((k) => k + 1);
        if (attempt.current.misses >= 2) {
          setArrows([{ uci: current.uci, brush: 'green' }]);
          setFeedback({ kind: 'bad', text: `Not quite. The move is ${current.san} — play it to continue.` });
        } else {
          setFeedback({ kind: 'bad', text: `${played?.san ?? 'That move'} is not in your repertoire. Try again.` });
        }
        return;
      }
      setArrows([]);
      const timeMs = performance.now() - attempt.current.shownAt;
      if (line.graded.has(current.fromFen) && !gradedThisLine.current.has(current.fromFen)) {
        gradedThisLine.current.add(current.fromFen);
        const res = await recordAttempt(
          db,
          line.repertoire.id!,
          current.fromFen,
          { misses: attempt.current.misses, usedHint: attempt.current.usedHint, timeMs },
          sessionId,
          mode === 'random' ? 'review' : mode, // random never grades; keeps the type narrow
          easyMs,
        );
        if (res) {
          const again = res.grade === Rating.Again;
          setStats((s) => ({ graded: s.graded + 1, again: s.again + (again ? 1 : 0), lines: s.lines }));
          setFeedback({
            kind: again ? 'bad' : 'ok',
            text: `${current.san} ✓ — ${gradeName(res.grade)}${again ? ' (will come back later this session)' : ''}`,
          });
          if (again) {
            const retry = await planRetry(db, line.repertoire, current.fromFen);
            if (retry) retries.current.push({ line: retry, notBefore: linesDone.current + 2 });
          }
        }
      } else {
        if (mode === 'random' && (attempt.current.misses > 0 || attempt.current.usedHint)) {
          setStats((s) => ({ ...s, again: s.again + 1 }));
        }
        setFeedback({ kind: 'ok', text: `${current.san} ✓` });
      }
      setPly((p) => p + 1);
    },
    [awaitingUser, line, current, fen, sessionId, mode, easyMs],
  );

  const hint = () => {
    if (!awaitingUser || !current) return;
    attempt.current.usedHint = true;
    setArrows([{ uci: current.uci, brush: 'blue' }]);
    setFeedback({ kind: 'info', text: mode === 'random' ? 'Hint shown.' : 'Hint shown — this card will be graded Again.' });
  };

  // ------------------------------------------------------------ watch phase
  const watchNext = () => setPly((p) => Math.min(p + 1, moves.length));
  const watchPrev = () => setPly((p) => Math.max(p - 1, 0));
  const startQuiz = () => {
    setPly(0);
    setFeedback(null);
    setPhase('play');
  };

  useEffect(() => {
    if (phase !== 'watch') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') watchNext();
      if (e.key === 'ArrowLeft') watchPrev();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (phase === 'finished' || (phase === 'loading' && !line)) {
    return (
      <div className="panel">
        {phase === 'loading' ? (
          <p>Loading…</p>
        ) : (
          <>
            <h2>
              {mode === 'learn' ? 'Nothing more to learn right now' : mode === 'random' ? 'No learned lines yet' : 'Review complete'}
            </h2>
            <p>
              {mode === 'random'
                ? 'Random practice uses lines whose moves you have all learned. Use Learn first.'
                : `${stats.graded} moves graded (${stats.again} missed) across ${stats.lines} lines.`}
              {mode === 'learn' && ' Every line is learned.'}
            </p>
            <button onClick={onExit}>Back to home</button>
          </>
        )}
      </div>
    );
  }

  const lastPlayed = moves[ply - 1] ?? null;
  const color = rep?.color ?? 'white';

  return (
    <div className="trainer">
      <Board
        fen={fen}
        orientation={color}
        movable={awaitingUser ? color : null}
        lastMove={lastMove}
        arrows={phase === 'watch' && current ? [{ uci: current.uci, brush: current.isMine ? 'green' : 'red' }] : arrows}
        onMove={onUserMove}
        syncKey={syncKey}
      />
      <div className="side">
        <div className="side-head">
          <h2>{mode === 'learn' ? 'Learn' : mode === 'random' ? 'Random line' : 'Review'} · {rep?.name}</h2>
          <button className="ghost" onClick={onExit}>End session</button>
        </div>
        <p className="muted">
          {mode === 'random'
            ? `${stats.lines} lines · ${stats.again} moves missed · practice only, schedule unchanged`
            : `${stats.graded} graded · ${stats.again} missed · ${stats.lines} lines`}
          {retries.current.length > 0 && ` · ${retries.current.length} to retry`}
        </p>
        <MoveList moves={moves} ply={ply} quiz={line?.quiz} hideFuture={phase !== 'watch'} />

        {phase === 'watch' && (
          <div className="box">
            <p className="muted">Watch the line once. Green arrow = your move, red = opponent.</p>
            {lastPlayed?.comment ? <p className="comment">{lastPlayed.san}: {lastPlayed.comment}</p> : null}
            <div className="row">
              <button onClick={watchPrev} disabled={ply === 0}>◀ Back</button>
              {ply < moves.length ? (
                <button onClick={watchNext}>Next ▶</button>
              ) : (
                <button className="primary" onClick={startQuiz}>Now play it</button>
              )}
              <button className="ghost" onClick={startQuiz}>Skip to quiz</button>
            </div>
          </div>
        )}

        {phase !== 'watch' && (
          <div className="box">
            {awaitingUser ? (
              <p><strong>Your move.</strong> {isRetry.current && '(retry)'}</p>
            ) : phase === 'lineDone' ? (
              <p>Line complete.</p>
            ) : (
              <p className="muted">…</p>
            )}
            {feedback && <p className={`feedback ${feedback.kind}`}>{feedback.text}</p>}
            {lastPlayed?.comment && lastPlayed.isMine && <p className="comment">{lastPlayed.san}: {lastPlayed.comment}</p>}
            {awaitingUser && (
              <button onClick={hint} className="ghost">{mode === 'random' ? 'Hint' : 'Hint (grades Again)'}</button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function MoveList({
  moves,
  ply,
  quiz,
  hideFuture,
}: {
  moves: PlannedLine['moves'];
  ply: number;
  quiz?: Set<string>;
  hideFuture: boolean;
}) {
  const startsBlack = moves[0]?.fromFen.split(' ')[1] === 'b';
  const items = moves.map((m, i) => {
    const idx = i + (startsBlack ? 1 : 0);
    const num = idx % 2 === 0 ? `${idx / 2 + 1}.` : i === 0 ? `${Math.floor(idx / 2) + 1}…` : '';
    const hidden = hideFuture && i >= ply;
    const cls = ['mv', i === ply - 1 ? 'cur' : '', m.isMine && quiz?.has(m.fromFen) ? 'quiz' : ''].join(' ');
    return (
      <span key={i} className={cls} title={m.comment}>
        {num && <span className="num">{num}</span>}
        {hidden ? '…' : m.san}
      </span>
    );
  });
  return <div className="movelist">{items}</div>;
}
