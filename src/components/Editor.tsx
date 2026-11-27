import { useCallback, useEffect, useState } from 'react';
import { Board } from './Board';
import { db, type Move, type Repertoire } from '../lib/db';
import { sideToMove } from '../lib/fen';
import {
  addMove,
  deleteMove,
  getChildren,
  importPgn,
  MoveConflictError,
  setMoveComment,
} from '../lib/repertoire';

interface Props {
  repertoire: Repertoire;
  onBack: () => void;
}

export function Editor({ repertoire, onBack }: Props) {
  const [path, setPath] = useState<Move[]>([]);
  const [children, setChildren] = useState<Move[]>([]);
  const [syncKey, setSyncKey] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [pgnText, setPgnText] = useState('');
  const [commentDraft, setCommentDraft] = useState('');
  const [incoming, setIncoming] = useState(0);

  const fen = path.length ? path[path.length - 1].toFen : repertoire.rootFen;
  const lastMove = path[path.length - 1];

  const refresh = useCallback(async () => {
    setChildren(await getChildren(db, repertoire.id!, fen));
    setIncoming(await db.moves.where({ repertoireId: repertoire.id!, toFen: fen }).count());
    if (lastMove?.id) {
      const fresh = await db.moves.get(lastMove.id);
      setCommentDraft(fresh?.comment ?? '');
    } else setCommentDraft('');
  }, [fen, repertoire.id, lastMove?.id]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const onMove = async (uci: string) => {
    setMessage(null);
    const existing = children.find((c) => c.uci === uci || c.uci === uci.slice(0, 4));
    if (existing) {
      setPath([...path, existing]);
      return;
    }
    try {
      const m = await addMove(db, repertoire.id!, fen, uci);
      if (m) setPath([...path, m]);
    } catch (e) {
      if (e instanceof MoveConflictError) {
        const ok = window.confirm(
          `You already play ${e.existing.san} here. Replace it (and its subtree, unless reached another way)?`,
        );
        if (ok) {
          const m = await addMove(db, repertoire.id!, fen, uci, { onConflict: 'replace' });
          if (m) setPath([...path, m]);
        } else {
          setSyncKey((k) => k + 1);
        }
      } else {
        setMessage((e as Error).message);
        setSyncKey((k) => k + 1);
      }
    }
  };

  const remove = async (m: Move) => {
    if (!window.confirm(`Delete ${m.san} and every line after it that isn't reachable another way?`)) return;
    await deleteMove(db, m.id!);
    await refresh();
  };

  const saveComment = async () => {
    if (!lastMove?.id) return;
    await setMoveComment(db, lastMove.id, commentDraft);
    setMessage('Comment saved.');
  };

  const runImport = async () => {
    const r = await importPgn(db, repertoire.id!, pgnText);
    const parts = [`Imported ${r.games} game(s), ${r.movesAdded} new moves.`];
    if (r.conflicts.length) parts.push(`${r.conflicts.length} conflict(s): ${r.conflicts.slice(0, 3).join('; ')}`);
    if (r.errors.length) parts.push(`${r.errors.length} error(s): ${r.errors.slice(0, 3).join('; ')}`);
    setMessage(parts.join(' '));
    if (!r.errors.length) setPgnText('');
    await refresh();
  };

  const myTurn = sideToMove(fen) === repertoire.color;

  return (
    <div className="trainer">
      <Board
        fen={fen}
        orientation={repertoire.color}
        movable="both"
        lastMove={lastMove?.uci}
        arrows={children.map((c) => ({ uci: c.uci, brush: c.isMine ? 'green' : 'red' }))}
        onMove={onMove}
        syncKey={syncKey}
      />
      <div className="side">
        <div className="side-head">
          <h2>Edit · {repertoire.name}</h2>
          <button className="ghost" onClick={onBack}>Done</button>
        </div>
        <div className="breadcrumb">
          <button className="link" onClick={() => setPath([])}>Start</button>
          {path.map((m, i) => (
            <button key={i} className="link" onClick={() => setPath(path.slice(0, i + 1))}>
              {i % 2 === 0 ? `${Math.floor(i / 2) + 1}.` : ''}
              {m.san}
            </button>
          ))}
        </div>
        <div className="row">
          <button onClick={() => setPath(path.slice(0, -1))} disabled={!path.length}>◀ Back</button>
          {incoming > 1 && <span className="muted">Transposition: {incoming} moves lead here.</span>}
        </div>

        <div className="box">
          <h3>{myTurn ? 'Your move here' : 'Opponent replies'}</h3>
          {children.length === 0 && (
            <p className="muted">
              No moves yet. Play a move on the board to add it
              {myTurn ? ' (you can store one move per position).' : ' (add as many replies as you want).'}
            </p>
          )}
          <ul className="children">
            {children.map((c) => (
              <li key={c.id}>
                <button className="link" onClick={() => setPath([...path, c])}>
                  {c.san}
                </button>
                {c.comment && <span className="muted"> — {c.comment}</span>}
                <button className="danger small" onClick={() => remove(c)} title="Delete move">✕</button>
              </li>
            ))}
          </ul>
        </div>

        {lastMove && (
          <div className="box">
            <h3>Comment on {lastMove.san}</h3>
            <textarea
              rows={3}
              value={commentDraft}
              onChange={(e) => setCommentDraft(e.target.value)}
              placeholder="Why is this move played? What is the idea?"
            />
            <button onClick={saveComment}>Save comment</button>
          </div>
        )}

        <details className="box">
          <summary>Import PGN into this repertoire</summary>
          <textarea
            rows={6}
            value={pgnText}
            onChange={(e) => setPgnText(e.target.value)}
            placeholder="1. e4 c6 2. d4 d5 (2... g6 3. Nc3) 3. Nc3 *"
          />
          <button onClick={runImport} disabled={!pgnText.trim()}>Import</button>
        </details>

        {message && <p className="feedback info">{message}</p>}
      </div>
    </div>
  );
}
