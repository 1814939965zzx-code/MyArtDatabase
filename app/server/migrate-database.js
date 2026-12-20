import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { databaseMigrationStatus } from "./db-migrations.js";
import { openDatabase } from "./db.js";

const mode = process.argv[2] ?? "--status";
if (!["--status", "--apply"].includes(mode) || process.argv.length > 3) {
  console.error("用法：npm run db:status 或 npm run db:migrate；DB_PATH选择数据库，执行迁移前先停止应用服务。");
  process.exitCode = 1;
} else {
  let db;
  try {
    const file = path.resolve(process.env.DB_PATH || fileURLToPath(new URL("../data/app.db", import.meta.url)));
    if (!existsSync(file)) throw new Error("数据库不存在；状态和迁移命令不会创建空库，请先核对DB_PATH");
    db = mode === "--apply" ? openDatabase(file) : new DatabaseSync(file, { readOnly: true });
    const status = databaseMigrationStatus(db);
    console.log(JSON.stringify({ database: file, ...status }, null, 2));
  } catch (error) {
    console.error("[artdatabase] " + error.message);
    process.exitCode = 1;
  } finally { db?.close(); }
}
