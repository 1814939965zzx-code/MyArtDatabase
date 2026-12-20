import { randomUUID } from "node:crypto";

export function ensureBackupSchema(db) {
  const cols = db.prepare("PRAGMA table_info(projects)").all().map(c => c.name);
  if (!cols.includes("origin_project_id")) db.exec("ALTER TABLE projects ADD COLUMN origin_project_id TEXT");
  if (!cols.includes("data_epoch")) db.exec("ALTER TABLE projects ADD COLUMN data_epoch TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS runtime_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS backup_commits (job_id TEXT PRIMARY KEY, result_json TEXT NOT NULL);`);
  db.prepare("INSERT OR IGNORE INTO runtime_state (key,value) VALUES ('data_epoch',?)").run(randomUUID());
  db.prepare("UPDATE projects SET data_epoch=? WHERE data_epoch IS NULL").run(randomUUID());
}
export function dataEpoch(db) { return db.prepare("SELECT value FROM runtime_state WHERE key='data_epoch'").get().value; }
/** Call within the import business transaction, never copy source epochs. */
export function changeDataEpoch(db) {
  const epoch=randomUUID(); db.prepare("UPDATE runtime_state SET value=? WHERE key='data_epoch'").run(epoch); return epoch;
}
