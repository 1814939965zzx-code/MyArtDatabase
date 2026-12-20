import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../server/db.js";
import { databaseMigrationStatus, runDatabaseMigrations, DATABASE_SCHEMA_VERSION } from "../server/db-migrations.js";
import { dataEpoch } from "../server/data-epoch.js";

const hasTable = (db, name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
function oldLibrary(file) {
  const db = openDatabase(file);
  db.exec(`INSERT INTO projects(id,name) VALUES('p','保留项目');
    INSERT INTO users(id,username,password_hash,role) VALUES('u','old-admin','preserve-hash','admin');
    INSERT INTO app_settings(key,value) VALUES('announcement.global.text','保留公告');
    INSERT INTO preview_pages(id,project_id,name) VALUES('page','p','保留Page');
    INSERT INTO preview_dimensions(id,page_id,left_label,right_label,sort_order) VALUES('d','page','左','右',0);
    ALTER TABLE preview_dimensions DROP COLUMN description;
    DROP TABLE schema_migrations; PRAGMA user_version=9;`);
  const epoch = dataEpoch(db); db.close(); return epoch;
}

test("v9升级前自动快照，保留账号公告和Page，版本记录及代次只更新一次", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "artdb-schema-")), file = path.join(root, "app.db");
  try {
    const epoch = oldLibrary(file), before = await readFile(file);
    let db = new DatabaseSync(file, { readOnly: true });
    assert.deepEqual(databaseMigrationStatus(db).pending.map(item => item.version), [10]); db.close();
    assert.deepEqual(await readFile(file), before, "只读状态查询不能升级数据库");
    db = openDatabase(file);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, DATABASE_SCHEMA_VERSION);
    assert.equal(db.prepare("SELECT password_hash FROM users WHERE id='u'").get().password_hash, "preserve-hash");
    assert.equal(db.prepare("SELECT value FROM app_settings").get().value, "保留公告");
    assert.equal(db.prepare("SELECT description FROM preview_dimensions WHERE id='d'").get().description, "");
    const upgradedEpoch = dataEpoch(db); assert.notEqual(upgradedEpoch, epoch);
    assert.equal(databaseMigrationStatus(db).history.length, 1); db.close();
    const backups = await readdir(path.join(root, "migration-backups")); assert.equal(backups.length, 1);
    const backup = new DatabaseSync(path.join(root, "migration-backups", backups[0]), { readOnly: true });
    assert.equal(backup.prepare("PRAGMA user_version").get().user_version, 9);
    assert.equal(hasTable(backup, "schema_migrations"), false);
    assert.equal(backup.prepare("SELECT name FROM projects").get().name, "保留项目"); backup.close();
    db = openDatabase(file); assert.equal(dataEpoch(db), upgradedEpoch); assert.equal(databaseMigrationStatus(db).history.length, 1); db.close();
    assert.equal((await readdir(path.join(root, "migration-backups"))).length, 1, "无待迁移时不重复备份");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("多版本按序执行，后一步失败会回滚前一步结构、数据和记录，可重新执行", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE original(value TEXT);INSERT INTO original VALUES('old');PRAGMA user_version=9");
    const migration10 = { version: 10, name: "add_field", up(db) { db.exec("ALTER TABLE original ADD COLUMN note TEXT;UPDATE original SET value='new'"); } };
    const bad = { version: 11, name: "second", up() { throw new Error("模拟迁移失败"); } };
    assert.throws(() => runDatabaseMigrations(db, { migrations: [migration10, bad] }), /模拟迁移失败/);
    assert.deepEqual(db.prepare("SELECT * FROM original").all().map(row => ({ ...row })), [{ value: "old" }]);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 9); assert.equal(hasTable(db, "schema_migrations"), false);
    const good = { version: 11, name: "second", up(db) { db.exec("UPDATE original SET note='done'"); } };
    const result = runDatabaseMigrations(db, { migrations: [migration10, good] });
    assert.deepEqual(result.applied.map(item => item.version), [10, 11]);
    assert.equal(databaseMigrationStatus(db, [migration10, good]).pending.length, 0);
    assert.deepEqual({ ...db.prepare("SELECT * FROM original").get() }, { value: "new", note: "done" });
  } finally { db.close(); }
});

test("旧结构初始化失败也回滚，不留下部分新表", () => {
  const db = new DatabaseSync(":memory:");
  try {
    assert.throws(() => runDatabaseMigrations(db, { initialize() { db.exec("CREATE TABLE partial(id TEXT);PRAGMA user_version=9"); throw new Error("初始化失败"); } }), /初始化失败/);
    assert.equal(hasTable(db, "partial"), false); assert.equal(db.prepare("PRAGMA user_version").get().user_version, 0);
  } finally { db.close(); }
});

test("未来版本拒绝旧程序打开，迁移历史被改也不继续写入", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "artdb-schema-guard-")), file = path.join(root, "future.db");
  try {
    let db = new DatabaseSync(file); db.exec("CREATE TABLE canary(value TEXT);INSERT INTO canary VALUES('untouched');PRAGMA user_version=999"); db.close();
    const before = await readFile(file); assert.throws(() => openDatabase(file), /高于程序支持/); assert.deepEqual(await readFile(file), before);
    const current = path.join(root, "current.db"); db = openDatabase(current); db.exec("UPDATE schema_migrations SET checksum='changed'"); db.close();
    assert.throws(() => openDatabase(current), /迁移记录与程序不一致/);
    assert.equal(existsSync(path.join(root, "migration-backups")), false, "拒绝时不创建备份或做结构修改");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("升级前快照失败即停止，旧字段与数据保持原状", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "artdb-schema-space-")), file = path.join(root, "app.db");
  try {
    oldLibrary(file); const blocked = path.join(root, "not-a-directory"); await writeFile(blocked, "keep");
    assert.throws(() => openDatabase(file, { migrationBackupDir: blocked }));
    const db = new DatabaseSync(file, { readOnly: true });
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 9); assert.equal(hasTable(db, "schema_migrations"), false);
    assert.equal(db.prepare("PRAGMA table_info(preview_dimensions)").all().some(column => column.name === "description"), false); db.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("迁移事务中直接退出，重开恢复旧数据后可以完整升级", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "artdb-schema-crash-")), file = path.join(root, "app.db");
  try {
    let db = new DatabaseSync(file); db.exec("CREATE TABLE original(value TEXT);INSERT INTO original VALUES('old');PRAGMA user_version=9"); db.close();
    const code = `import {DatabaseSync} from 'node:sqlite';import {runDatabaseMigrations} from ${JSON.stringify(new URL("../server/db-migrations.js", import.meta.url).href)};const db=new DatabaseSync(process.env.MIGRATION_TEST_DB);runDatabaseMigrations(db,{migrations:[{version:10,name:'crash',up(db){db.exec("ALTER TABLE original ADD COLUMN note TEXT;UPDATE original SET value='partial'");process.exit(17);}}]});`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-"], { input: code, env: { ...process.env, MIGRATION_TEST_DB: file }, windowsHide: true, encoding: "utf8" });
    assert.equal(child.status, 17, child.stderr);
    db = new DatabaseSync(file); assert.deepEqual({ ...db.prepare("SELECT * FROM original").get() }, { value: "old" });
    assert.equal(hasTable(db, "schema_migrations"), false);
    runDatabaseMigrations(db, { migrations: [{ version: 10, name: "complete", up(db) { db.exec("ALTER TABLE original ADD COLUMN note TEXT;UPDATE original SET note='complete'"); } }] });
    assert.equal(db.prepare("SELECT note FROM original").get().note, "complete"); db.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});
