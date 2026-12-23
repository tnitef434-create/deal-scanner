import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.ts';

mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(config.dataDir + '/deals.db');
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS memo (key TEXT PRIMARY KEY, value TEXT NOT NULL, saved INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS votes (domain TEXT, code TEXT, up INTEGER DEFAULT 0, down INTEGER DEFAULT 0, PRIMARY KEY (domain, code));
  CREATE TABLE IF NOT EXISTS results (id TEXT PRIMARY KEY, input TEXT, home TEXT, title TEXT, result TEXT, saved INTEGER);
`);
// Scans from the first version had countable numbers as ids.
if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'scans'").get()) {
  db.exec('INSERT OR IGNORE INTO results SELECT CAST(id AS TEXT), input, home, title, result, saved FROM scans; DROP TABLE scans;');
}

const HOUR = 3_600_000;
db.prepare('DELETE FROM memo WHERE saved < ?').run(Date.now() - 14 * 24 * HOUR);

export function readMemo<T>(key: string, maxAgeHours = Infinity): T | undefined {
  const row = db.prepare('SELECT value, saved FROM memo WHERE key = ?').get(key) as { value: string; saved: number } | undefined;
  return row && Date.now() - row.saved < maxAgeHours * HOUR ? (JSON.parse(row.value) as T) : undefined;
}

export function writeMemo(key: string, value: unknown) {
  db.prepare('INSERT OR REPLACE INTO memo VALUES (?, ?, ?)').run(key, JSON.stringify(value), Date.now());
}

/** Remembers a result. Errors are never stored, so a failed lookup is tried again next time. */
export async function memo<T>(key: string, hours: number, load: () => Promise<T>): Promise<T> {
  const hit = readMemo<T>(key, hours);
  if (hit !== undefined) return hit;
  const value = await load();
  writeMemo(key, value);
  return value;
}

export function votesFor(domain: string): Map<string, { up: number; down: number }> {
  const rows = db.prepare('SELECT code, up, down FROM votes WHERE domain = ?').all(domain) as { code: string; up: number; down: number }[];
  return new Map(rows.map((r) => [r.code, { up: r.up, down: r.down }]));
}

export function vote(domain: string, code: string, worked: boolean) {
  db.prepare(`INSERT INTO votes VALUES (?, ?, ?, ?)
    ON CONFLICT (domain, code) DO UPDATE SET up = up + excluded.up, down = down + excluded.down`)
    .run(domain, code, worked ? 1 : 0, worked ? 0 : 1);
}

export function saveScan(input: string, home: string, title: string, result: unknown): string {
  const id = randomBytes(8).toString('hex');
  db.prepare('INSERT INTO results VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, input, home, title, JSON.stringify(result), Date.now());
  db.exec('DELETE FROM results WHERE rowid NOT IN (SELECT rowid FROM results ORDER BY rowid DESC LIMIT 200)');
  return id;
}
export const recentScans = () => db.prepare('SELECT id, input, home, title, saved FROM results WHERE rowid IN (SELECT MAX(rowid) FROM results GROUP BY input, home) ORDER BY rowid DESC LIMIT 12').all();
export function loadScan(id: string): unknown {
  const row = db.prepare('SELECT result FROM results WHERE id = ?').get(id) as { result: string } | undefined;
  return row && JSON.parse(row.result);
}
