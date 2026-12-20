import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, unlinkSync } from "node:fs";
import path from "node:path";

export const LEGACY_SCHEMA_VERSION = 9;
export const DATABASE_SCHEMA_VERSION = 10;

// Published migrations are immutable. Add the next consecutive version instead
// of editing a recorded migration. Keep up() synchronous and transaction-free.
export const DATABASE_MIGRATIONS = Object.freeze([
  {
    version: 10,
    name: "register_legacy_v9_baseline",
    up(db) {
      // The legacy initializer has supplied the canonical v9 business schema.
      // From this version onward every structural upgrade has a durable receipt.
      if (!db.prepare("PRAGMA table_info(preview_dimensions)").all().some(column => column.name === "description")) {
        throw new Error("维度说明字段缺失，无法登记迁移基线");
      }
    },
  },
]);

function migrationError(message) {
  return Object.assign(new Error(message), { code: "DATABASE_MIGRATION_FAILED" });
}
const checksum = migration => createHash("sha256").update(`${migration.version}\n${migration.name}\n${migration.up.toString().replaceAll("\r\n", "\n")}`).digest("hex");

/** Read-only, including when called on a legacy database with no history table. */
export function databaseMigrationStatus(db, migrations = DATABASE_MIGRATIONS) {
  if (!migrations.length || migrations.some((migration, index) => migration.version !== LEGACY_SCHEMA_VERSION + index + 1 || !migration.name || typeof migration.up !== "function")) {
    throw migrationError("数据库迁移清单必须从v10开始连续编号");
  }
  const targetVersion = migrations.at(-1).version;
  const currentVersion = db.prepare("PRAGMA user_version").get().user_version;
  if (currentVersion > targetVersion) throw migrationError(`数据库版本v${currentVersion}高于程序支持的v${targetVersion}，请升级程序，不能直接降级数据库`);
  const hasHistory = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get());
  const history = hasHistory ? db.prepare("SELECT version,name,checksum,applied_at FROM schema_migrations ORDER BY version").all() : [];
  for (const migration of migrations) {
    const recorded = history.find(entry => entry.version === migration.version);
    if (migration.version <= currentVersion && !recorded) throw migrationError(`v${migration.version}缺少迁移记录，请检查数据库来源`);
    if (recorded && (recorded.version > currentVersion || recorded.name !== migration.name || recorded.checksum !== checksum(migration))) {
      throw migrationError(`v${migration.version}迁移记录与程序不一致，已停止升级`);
    }
  }
  if (history.some(entry => !migrations.some(migration => migration.version === entry.version))) throw migrationError("数据库包含当前程序不认识的迁移记录");
  return { currentVersion, targetVersion, history, pending: migrations.filter(migration => migration.version > currentVersion).map(({ version, name }) => ({ version, name })) };
}

/** A system-upgrade snapshot deliberately includes accounts; it is never an export ZIP. */
export function createMigrationBackup(db, dbPath, backupDirectory) {
  if (dbPath === ":memory:" || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get()) return null;
  const directory = path.resolve(backupDirectory || path.join(path.dirname(path.resolve(dbPath)), "migration-backups"));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, `before-upgrade-${Date.now()}-${randomUUID()}.sqlite`);
  // Reserve a private file exclusively before SQLite writes any account data.
  closeSync(openSync(file, "wx", 0o600));
  try { db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`); }
  catch (error) { try { unlinkSync(file); } catch { /* Only this newly owned path is eligible for cleanup. */ } throw error; }
  let fd;
  try { fd = openSync(file, "r+"); fsyncSync(fd); } finally { if (fd !== undefined) closeSync(fd); }
  fd = undefined;
  try { fd = openSync(directory, "r"); fsyncSync(fd); }
  catch (error) { if (process.platform !== "win32" || !["EPERM", "EACCES", "EISDIR", "EINVAL"].includes(error.code)) throw error; }
  finally { if (fd !== undefined) closeSync(fd); }
  return file;
}

/** Initialization, all pending versions and receipts commit as one SQLite transaction. */
export function runDatabaseMigrations(db, { initialize, afterUpgrade, migrations = DATABASE_MIGRATIONS } = {}) {
  databaseMigrationStatus(db, migrations); // Reject future/drifted databases before any writes.
  db.exec("PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
  try {
    const before = databaseMigrationStatus(db, migrations);
    initialize?.(db);
    const initializedVersion = db.prepare("PRAGMA user_version").get().user_version;
    if (initializedVersion < LEGACY_SCHEMA_VERSION || initializedVersion > before.targetVersion) throw migrationError("旧库初始化后版本无效");
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    for (const migration of migrations) {
      if (migration.version <= initializedVersion) continue;
      migration.up(db);
      db.exec(`PRAGMA user_version=${migration.version}`);
      db.prepare("INSERT INTO schema_migrations(version,name,checksum) VALUES(?,?,?)").run(migration.version, migration.name, checksum(migration));
    }
    if (before.pending.length) afterUpgrade?.(db);
    if (db.prepare("PRAGMA foreign_key_check").all().length) throw migrationError("数据库迁移后的引用校验失败");
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw migrationError("数据库迁移后的完整性检查失败");
    databaseMigrationStatus(db, migrations);
    db.exec("COMMIT");
    return { fromVersion: before.currentVersion, toVersion: before.targetVersion, applied: before.pending };
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* Preserve the original migration error. */ }
    throw error;
  }
}
