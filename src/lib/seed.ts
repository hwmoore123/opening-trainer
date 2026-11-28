import type { Color, TrainerDB } from './db';
import { parsePgn } from './pgn';
import { createRepertoire, importPgn, type ImportResult } from './repertoire';
import { getSetting, setSetting } from './session';

/**
 * Every PGN file in /data is bundled and imported on the first run after it
 * appears, and again whenever its content changes. The file's headers decide where it goes:
 *   [Color "white"|"black"]      which side I play (required)
 *   [Repertoire "White"]         repertoire name; created if missing
 *                                (default: "White repertoire" / "Black repertoire")
 *   [RenamedFrom "Old name"]     optional: if no repertoire has the new name yet, the one with
 *                                this name and color is renamed in place (same id, so all
 *                                cards and review history stay attached)
 * Opening content lives only in those PGN files, never in code.
 */
const files = import.meta.glob('../../data/*.pgn', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

export interface SeedReport {
  file: string;
  repertoire: string;
  result: ImportResult;
}

export async function seedFromPgn(db: TrainerDB, name: string, text: string): Promise<SeedReport> {
  const headers = parsePgn(text)[0]?.headers ?? {};
  const color = (headers.Color ?? '').toLowerCase() as Color;
  if (color !== 'white' && color !== 'black') throw new Error(`${name}: needs a [Color "white"|"black"] header`);
  const repName = headers.Repertoire ?? (color === 'white' ? 'White repertoire' : 'Black repertoire');
  const find = (n: string) => db.repertoires.filter((r) => r.name === n && r.color === color).first();
  let existing = await find(repName);
  if (!existing && headers.RenamedFrom) {
    existing = await find(headers.RenamedFrom);
    if (existing) {
      await db.repertoires.update(existing.id!, { name: repName });
      existing = { ...existing, name: repName };
    }
  }
  const id = existing?.id ?? (await createRepertoire(db, repName, color, headers.FEN));
  const result = await importPgn(db, id, text);
  return { file: name, repertoire: repName, result };
}

/** Cheap content fingerprint so an edited file is re-imported. */
function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

let running: Promise<SeedReport[]> | null = null;

/**
 * Import each bundled PGN once, and again whenever its content changes.
 * Imports only add moves, so learning progress is kept; moves removed from a
 * file are not deleted from the database (delete them in the editor).
 */
export function seedBundledOpenings(db: TrainerDB): Promise<SeedReport[]> {
  running ??= (async () => {
    const legacy = await getSetting<string[] | Record<string, string>>(db, 'seededFiles', {});
    const done: Record<string, string> = Array.isArray(legacy) ? {} : { ...legacy };
    const reports: SeedReport[] = [];
    for (const [path, text] of Object.entries(files)) {
      const name = path.split('/').pop()!;
      const h = hash(text);
      if (done[name] === h) continue;
      reports.push(await seedFromPgn(db, name, text));
      done[name] = h;
      await setSetting(db, 'seededFiles', done);
    }
    return reports;
  })();
  return running;
}
