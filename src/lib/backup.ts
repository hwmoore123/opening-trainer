import { TABLES, type TrainerDB } from './db';

export const BACKUP_FORMAT = 'opening-trainer-backup';
export const BACKUP_VERSION = 1;

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  tables: Record<(typeof TABLES)[number], unknown[]>;
}

export async function exportDatabase(db: TrainerDB): Promise<Backup> {
  const tables = {} as Backup['tables'];
  for (const name of TABLES) tables[name] = await db.table(name).toArray();
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), tables };
}

/** Replace the whole database with the contents of a backup. */
export async function importDatabase(db: TrainerDB, data: unknown): Promise<void> {
  const backup = data as Backup;
  if (!backup || backup.format !== BACKUP_FORMAT || !backup.tables) {
    throw new Error('Not an opening-trainer backup file.');
  }
  if (backup.version > BACKUP_VERSION) throw new Error(`Backup version ${backup.version} is newer than this app.`);
  await db.transaction('rw', TABLES.map((t) => db.table(t)), async () => {
    for (const name of TABLES) {
      await db.table(name).clear();
      const rows = backup.tables[name] ?? [];
      if (rows.length) await db.table(name).bulkAdd(rows);
    }
  });
}

export function downloadFile(filename: string, content: string, type = 'application/json'): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
