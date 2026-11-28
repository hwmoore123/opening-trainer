import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { db, type Color, type Repertoire } from './lib/db';
import { seedBundledOpenings } from './lib/seed';
import {
  countDue,
  countNew,
  getSetting,
  planLearnLine,
  planRandomLine,
  planReview,
  setSetting,
  type PlannedLine,
} from './lib/session';
import { createRepertoire, deleteRepertoire, exportRepertoirePgn, importPgn } from './lib/repertoire';
import { downloadFile, exportDatabase, importDatabase } from './lib/backup';
import { Editor } from './components/Editor';
import { Trainer } from './components/Trainer';

type View =
  | { kind: 'home' }
  | { kind: 'edit'; rep: Repertoire }
  | { kind: 'learn'; rep: Repertoire }
  | { kind: 'random'; rep: Repertoire }
  | { kind: 'review'; reps: Repertoire[] };

interface RepStats {
  rep: Repertoire;
  positions: number;
  cards: number;
  due: number;
  fresh: number;
}

export default function App() {
  const [view, setView] = useState<View>({ kind: 'home' });
  const [ready, setReady] = useState(false);
  const [seedError, setSeedError] = useState<string | null>(null);

  useEffect(() => {
    seedBundledOpenings(db)
      .then((reports) => {
        const issues = reports.flatMap((r) =>
          [...r.result.conflicts, ...r.result.errors].map((m) => `${r.file}: ${m}`),
        );
        if (issues.length) {
          setSeedError(
            `Some bundled lines were skipped because your repertoire already has a different move there ` +
              `(your move is kept): ${issues.slice(0, 3).join('; ')}${issues.length > 3 ? ` (+${issues.length - 3} more)` : ''}`,
          );
        }
      })
      .catch((e) => setSeedError(String(e)))
      .finally(() => setReady(true));
  }, []);

  if (!ready) return <div className="app"><p>Loading…</p></div>;

  return (
    <div className="app">
      <header>
        <h1 onClick={() => setView({ kind: 'home' })}>♞ Opening Trainer</h1>
      </header>
      {seedError && <p className="feedback bad">{seedError}</p>}
      {view.kind === 'home' && <Home setView={setView} />}
      {view.kind === 'edit' && <Editor repertoire={view.rep} onBack={() => setView({ kind: 'home' })} />}
      {view.kind === 'learn' && <LearnSession rep={view.rep} onExit={() => setView({ kind: 'home' })} />}
      {view.kind === 'random' && <RandomSession rep={view.rep} onExit={() => setView({ kind: 'home' })} />}
      {view.kind === 'review' && <ReviewSession reps={view.reps} onExit={() => setView({ kind: 'home' })} />}
    </div>
  );
}

function LearnSession({ rep, onExit }: { rep: Repertoire; onExit: () => void }) {
  const next = useCallback(async () => planLearnLine(db, rep, Infinity), [rep]);
  return <Trainer mode="learn" nextLine={next} onExit={onExit} />;
}

function RandomSession({ rep, onExit }: { rep: Repertoire; onExit: () => void }) {
  const last = useRef<string | undefined>(undefined);
  const next = useCallback(async () => {
    const l = await planRandomLine(db, rep, last.current);
    last.current = l ? l.moves[l.moves.length - 1]?.toFen : undefined;
    return l;
  }, [rep]);
  return <Trainer mode="random" nextLine={next} onExit={onExit} />;
}

function ReviewSession({ reps, onExit }: { reps: Repertoire[]; onExit: () => void }) {
  const queue = useMemo<{ plan: Promise<PlannedLine[]>; i: number }>(
    () => ({ plan: planReview(db, reps), i: 0 }),
    [reps],
  );
  const next = useCallback(async () => {
    const plan = await queue.plan;
    return plan[queue.i++] ?? null;
  }, [queue]);
  return <Trainer mode="review" nextLine={next} onExit={onExit} />;
}

function Home({ setView }: { setView: (v: View) => void }) {
  const [stats, setStats] = useState<RepStats[]>([]);
  const [easyMs, setEasyMs] = useState(3000);
  const [name, setName] = useState('');
  const [color, setColor] = useState<Color>('white');
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const reps = await db.repertoires.toArray();
    setStats(
      await Promise.all(
        reps.map(async (rep) => ({
          rep,
          positions: await db.positions.where({ repertoireId: rep.id! }).count(),
          cards: await db.cards.where({ repertoireId: rep.id! }).count(),
          due: await countDue(db, rep.id!),
          fresh: await countNew(db, rep.id!),
        })),
      ),
    );
    setEasyMs(await getSetting(db, 'easyMs', 3000));
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 30_000); // learning-step cards become due within minutes
    return () => clearInterval(t);
  }, [load]);

  const totalDue = stats.reduce((n, s) => n + s.due, 0);
  const totalNew = stats.reduce((n, s) => n + s.fresh, 0);

  const create = async () => {
    if (!name.trim()) return;
    await createRepertoire(db, name.trim(), color);
    setName('');
    load();
  };

  const remove = async (rep: Repertoire) => {
    if (!window.confirm(`Delete repertoire "${rep.name}" with all its moves and review history? This cannot be undone.`)) return;
    await deleteRepertoire(db, rep.id!);
    load();
  };

  const exportJson = async () => {
    const data = await exportDatabase(db);
    downloadFile(`opening-trainer-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data));
  };

  const importJson = async (file: File) => {
    if (!window.confirm('Replace ALL current data with this backup?')) return;
    try {
      await importDatabase(db, JSON.parse(await file.text()));
      setMessage('Backup restored.');
    } catch (e) {
      setMessage(`Import failed: ${(e as Error).message}`);
    }
    load();
  };

  const importPgnFile = async (rep: Repertoire, file: File) => {
    const r = await importPgn(db, rep.id!, await file.text());
    setMessage(
      `${file.name}: ${r.games} game(s), ${r.movesAdded} new moves` +
        (r.conflicts.length ? `, ${r.conflicts.length} conflicts (first move kept)` : '') +
        (r.errors.length ? `, ${r.errors.length} errors: ${r.errors.slice(0, 2).join('; ')}` : ''),
    );
    load();
  };

  const exportPgn = async (rep: Repertoire) => {
    downloadFile(`${rep.name.replace(/\W+/g, '-')}.pgn`, await exportRepertoirePgn(db, rep.id!), 'application/x-chess-pgn');
  };

  return (
    <div className="home">
      <section className="hero">
        <div>
          <h2>{totalDue} due</h2>
          <p className="muted">{totalNew} new cards to learn</p>
        </div>
        <button
          className="primary big"
          disabled={totalDue === 0}
          onClick={() => setView({ kind: 'review', reps: stats.filter((s) => s.due > 0).map((s) => s.rep) })}
        >
          Start review
        </button>
      </section>

      <section>
        <h2>Repertoires</h2>
        <table className="reps">
          <thead>
            <tr><th>Name</th><th>Color</th><th>Positions</th><th>Cards</th><th>New</th><th>Due</th><th /></tr>
          </thead>
          <tbody>
            {stats.map((s) => (
              <tr key={s.rep.id}>
                <td>{s.rep.name}</td>
                <td>{s.rep.color}</td>
                <td>{s.positions}</td>
                <td>{s.cards}</td>
                <td>{s.fresh}</td>
                <td>{s.due}</td>
                <td className="actions">
                  <button disabled={s.fresh === 0} onClick={() => setView({ kind: 'learn', rep: s.rep })}>Learn</button>
                  <button disabled={s.due === 0} onClick={() => setView({ kind: 'review', reps: [s.rep] })}>Review</button>
                  <button disabled={s.cards - s.fresh === 0} title="Quiz a random line you have learned (does not change your schedule)"
                    onClick={() => setView({ kind: 'random', rep: s.rep })}>Random</button>
                  <button onClick={() => setView({ kind: 'edit', rep: s.rep })}>Edit</button>
                  <label className="button">
                    Import PGN
                    <input type="file" accept=".pgn,text/plain" hidden onChange={(e) => e.target.files?.[0] && importPgnFile(s.rep, e.target.files[0])} />
                  </label>
                  <button onClick={() => exportPgn(s.rep)}>PGN</button>
                  <button className="danger" onClick={() => remove(s.rep)}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row">
          <input placeholder="New repertoire name" value={name} onChange={(e) => setName(e.target.value)} />
          <select value={color} onChange={(e) => setColor(e.target.value as Color)}>
            <option value="white">I play White</option>
            <option value="black">I play Black</option>
          </select>
          <button onClick={create} disabled={!name.trim()}>Create</button>
        </div>
      </section>

      <section>
        <h2>Settings & backup</h2>
        <div className="row">
          <label>"Easy" if faster than (s) <input type="number" min={0.5} step={0.5} value={easyMs / 1000}
            onChange={async (e) => { await setSetting(db, 'easyMs', Number(e.target.value) * 1000); load(); }} /></label>
        </div>
        <div className="row">
          <button onClick={exportJson}>Export JSON backup</button>
          <label className="button">
            Import JSON backup
            <input type="file" accept=".json,application/json" hidden onChange={(e) => e.target.files?.[0] && importJson(e.target.files[0])} />
          </label>
        </div>
        {message && <p className="feedback info">{message}</p>}
      </section>
    </div>
  );
}
