import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createMaintenance } from "../server/maintenance.js";
import { createBackupJobs } from "../server/backup-jobs.js";
import { openDatabase } from "../server/db.js";
import { createUser, createSession, sessionCookieHeader, createApiToken } from "../server/auth.js";
import { handleApi } from "../server/routes.js";
import { pauseTranscodes, waitForTranscodesIdle, enqueueVideoTranscode } from "../server/transcode.js";

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function fixture(options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "artdb-maintenance-"));
  const db = openDatabase(":memory:");
  const maintenance = createMaintenance();
  const activeTranscode = deferred();
  let paused = false;
  let writesFinished = false;
  const jobs = createBackupJobs({ root: path.join(root, "jobs"), mediaRoot: path.join(root, "media"), maintenance,
    transcodes: { pause: () => { paused = true; return () => { paused = false; }; }, waitForIdle: () => activeTranscode.promise },
    inspectStorage: async () => { assert.equal(writesFinished, true); return 10 * 1024 ** 3; }, ...options });
  const admin = createUser(db, { username: "admin", password: "password123", role: "admin" });
  const member = createUser(db, { username: "member", password: "password123", role: "member" });
  const cookie = (id) => { const s = createSession(db, id, false); return sessionCookieHeader(s.token, s.maxAge).split(";")[0]; };
  const cookies = { admin: cookie(admin.id), member: cookie(member.id) };
  const ctx = { db, maintenance, backupJobs: jobs, store: {} };
  const req = (url, { who = "admin", method = "GET", headers = {}, ...init } = {}) =>
    handleApi(new Request(`http://localhost${url}`, { method, headers: { ...(who ? { cookie: cookies[who] } : {}), ...headers }, ...init }), ctx);
  return { root, db, maintenance, jobs, ctx, req, admin, cookies, activeTranscode,
    paused: () => paused, finishWrites: () => { writesFinished = true; },
    close: async () => { activeTranscode.resolve(); writesFinished = true; await jobs.waitForIdle(); db.close(); await rm(root, { recursive: true, force: true }); } };
}

test("维护等待完整请求和活动转码，阻止所有业务读写及成员登录，管理员进度可见", async () => {
  const f = await fixture();
  try {
    // An admitted upload-like streaming request remains counted until JSON/body and write finish.
    let body;
    const stream = new ReadableStream({ start(c) { body = c; } });
    const write = f.req("/api/projects", { method: "POST", body: stream, duplex: "half" });
    const start = await f.req("/api/admin/backups/maintenance-check", { method: "POST", headers: { "Idempotency-Key": "check-request-1" } });
    assert.equal(start.status, 202);
    const {jobId} = await start.json();
    assert.equal(f.paused(), true);
    assert.equal((await f.req("/api/library")).status, 503);
    assert.equal((await f.req("/api/preview-values", {method: "PATCH", body: "{}"})).status, 503);
    assert.equal((await f.req("/api/auth/guest", {who: null, method: "POST"})).status, 503);
    const login = (username) => f.req("/api/auth/login", { who: null, method: "POST", body: JSON.stringify({username, password: "password123"}) });
    assert.equal((await login("member")).status, 503);
    assert.equal((await login("admin")).status, 200);
    const memberStatus = await (await f.req("/api/maintenance", {who: "member"})).json();
    assert.equal(memberStatus.maintenance.active, true);
    assert.equal(memberStatus.maintenance.jobId, undefined);
    assert.equal((await f.req("/api/admin/backups")).status, 200);
    const again = await (await f.req("/api/admin/backups/maintenance-check", {method: "POST", headers: {"Idempotency-Key": "check-request-1"}})).json();
    assert.equal(again.jobId, jobId);
    assert.equal((await f.req("/api/admin/backups/maintenance-check", {method: "POST", headers: {"Idempotency-Key": "check-request-2"}})).status, 409);
    body.enqueue(new TextEncoder().encode('{"name":"在途项目"}')); body.close();
    assert.equal((await write).status, 201);
    f.finishWrites(); await tick();
    assert.equal(f.jobs.get(jobId).state, "waiting_for_quiescence", "仍等待活动转码，未开始读取存储");
    f.activeTranscode.resolve(); await f.jobs.waitForIdle();
    assert.equal(f.jobs.get(jobId).state, "completed");
    assert.equal(f.maintenance.snapshot().active, false);
    assert.equal(f.paused(), false);
    assert.equal((await f.req("/api/library")).status, 200);
    const onDisk = JSON.parse(await readFile(path.join(f.root, "jobs", `${jobId}.json`), "utf8"));
    assert.equal(onDisk.state, "completed");
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM projects").get().n, 1, "准备检查没有添加/覆盖业务数据");
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 2);
  } finally { await f.close(); }
});

test("备份接口只接受管理员Cookie，包括Bearer和Cookie同时存在时拒绝；导出导入未开放", async () => {
  const f = await fixture();
  try {
    const token = createApiToken(f.db, f.admin.id, "test");
    for (const url of ["/api/admin/backups", "/api/admin/backups/export", "/api/admin/backups/import", "/api/admin/backups/import/fake/apply"]) {
      assert.equal((await f.req(url, {who: "member"})).status, 403);
      assert.equal((await f.req(url, {who: null})).status, 401);
      assert.equal((await f.req(url, {headers:{authorization:`Bearer ${token.raw}`}})).status, 403);
    }
    assert.equal((await f.req("/api/admin/backups/export", {method:"POST"})).status, 501);
    assert.equal((await f.req("/api/admin/backups/import", {method:"POST"})).status, 501);
    assert.equal((await f.req("/api/admin/backups/maintenance-check", {method:"POST"})).status, 400);
  } finally { await f.close(); }
});

test("空间不足安全结束，不残留维护锁；重新加载保留结果与幂等身份", async () => {
  const f = await fixture({inspectStorage: async () => 0});
  try {
    f.activeTranscode.resolve(); f.finishWrites();
    const job = f.jobs.startCheck("disk-space-check"); await f.jobs.waitForIdle();
    assert.equal(f.jobs.get(job.id).errorCode, "INSUFFICIENT_DISK_SPACE");
    assert.equal(f.maintenance.snapshot().active, false);
    const second = createBackupJobs({root:path.join(f.root,"jobs"),mediaRoot:path.join(f.root,"media"),maintenance:createMaintenance(),transcodes:{pause:()=>()=>{},waitForIdle:async()=>{}}});
    assert.equal(second.get(job.id).state, "failed");
    assert.equal(second.startCheck("disk-space-check").id, job.id);
  } finally { await f.close(); }
});

test("重启：纯检查中断可安全失败，未知写任务或坏记录必须保持维护", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "artdb-recovery-"));
  try {
    const jobsRoot = path.join(root,"jobs"); await mkdir(jobsRoot);
    const id = randomUUID();
    const record = {version:1,id, kind:"maintenance_check", state:"checking_storage", stage:"checking_storage",createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),processedBytes:0};
    await writeFile(path.join(jobsRoot,`${id}.json`),JSON.stringify(record));
    const make = (maintenance) => createBackupJobs({root:jobsRoot,mediaRoot:path.join(root,"media"),maintenance,transcodes:{pause:()=>()=>{},waitForIdle:async()=>{}}});
    const gate = createMaintenance(); const recovered = make(gate);await recovered.ready;
    assert.equal(recovered.get(id).state,"failed"); assert.equal(gate.snapshot().active,false);
    await writeFile(path.join(jobsRoot,`${id}.json`),JSON.stringify({...record,kind:"import",state:"applying"}));
    const uncertain = createMaintenance(); await make(uncertain).ready;
    assert.equal(uncertain.snapshot().phase,"recovery_required");
    await writeFile(path.join(jobsRoot,`${id}.json`),"corrupt");
    const invalid = createMaintenance(); await make(invalid).ready;
    assert.equal(invalid.snapshot().active,true);
    assert.equal(await readFile(path.join(jobsRoot,`${id}.json`),"utf8"),"corrupt", "不能删除无法判定的记录");
  } finally { await rm(root,{recursive:true,force:true}); }
});

test("转码暂停可嵌套，未释放全部暂停时不能派发排队任务", async () => {
  let started = 0;
  const db = {prepare: () => ({get: () => {started += 1; return null;}})};
  const a = pauseTranscodes(); const b = pauseTranscodes();
  enqueueVideoTranscode({db,store:{},assetId:"queued"});
  assert.equal(started,0); await waitForTranscodesIdle();
  a(); assert.equal(started,0); b(); await waitForTranscodesIdle(); assert.equal(started,1);
});

test("数据库连接启用 busy_timeout，API 鉴权遇到 SQLITE_BUSY 仍返回 JSON", async () => {
  const f = await fixture();
  try {
    assert.equal(f.db.prepare("PRAGMA busy_timeout").get().timeout, 30000);
    const ctx = { db: { prepare() { throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 }); } }, maintenance: createMaintenance() };
    const response = await handleApi(new Request("http://localhost/api/admin/backups", { headers: { cookie: "artdb_session=busy" } }), ctx);
    assert.equal(response.status, 503);
    assert.match(response.headers.get("content-type") || "", /application\/json/);
    assert.equal((await response.json()).code, "DATABASE_BUSY");
  } finally { await f.close(); }
});

test("真实进程重启先恢复维护门禁，不重置未决写任务的素材记录", async () => {
  const root=await mkdtemp(path.join(tmpdir(),"artdb-maintenance-boot-"));
  let child;
  try {
    const dbPath=path.join(root,"app.db"); const db=openDatabase(dbPath);
    createUser(db,{username:"admin",password:"password123",role:"admin"});
    db.prepare("INSERT INTO assets (id,name,file_name,storage_key,mime_type,transcode_status) VALUES ('pending','pending','pending.mp4','pending','video/mp4','processing')").run();db.close();
    const jobsRoot=path.join(root,"backup-jobs");await mkdir(jobsRoot);
    const id=randomUUID();await writeFile(path.join(jobsRoot,`${id}.json`),JSON.stringify({version:1,id,kind:"import",state:"applying",stage:"applying",processedBytes:0,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}));
    const probe=createServer();await new Promise(resolve=>probe.listen(0,"127.0.0.1",resolve));
    const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
    child=spawn(process.execPath,["server/index.js"],{cwd:fileURLToPath(new URL("../",import.meta.url)),env:{...process.env,PORT:String(port),DB_PATH:dbPath,STORE_ROOT:path.join(root,"media"),BACKUP_JOBS_DIR:jobsRoot,SEED_DEMO:"0"},stdio:["ignore","pipe","pipe"],windowsHide:true});
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(new Error("服务器启动超时")),8000);
      child.once("error",error=>{clearTimeout(timeout);reject(error);});
      child.once("exit",code=>{clearTimeout(timeout);reject(new Error(`服务器提前退出 ${code}`));});
      child.stdout.on("data",chunk=>{if(chunk.toString().includes("服务已启动")){clearTimeout(timeout);resolve();}});
    });
    const base=`http://127.0.0.1:${port}`;
    assert.equal((await (await fetch(`${base}/api/maintenance`)).json()).maintenance.phase,"recovery_required");
    assert.equal((await fetch(`${base}/api/library`)).status,503);
    const login=await fetch(`${base}/api/auth/login`,{method:"POST",body:JSON.stringify({username:"admin",password:"password123"})});
    assert.equal(login.status,200);
    const cookie=login.headers.getSetCookie().find(value=>value.startsWith("artdb_session=")).split(";")[0];
    const records=await (await fetch(`${base}/api/admin/backups`,{headers:{cookie}})).json();
    assert.equal(records.jobs[0].state,"recovery_required");
    const disk=new DatabaseSync(dbPath,{readOnly:true});
    assert.equal(disk.prepare("SELECT transcode_status FROM assets WHERE id='pending'").get().transcode_status,"processing");disk.close();
  }finally{
    if(child && child.exitCode===null){const exit=new Promise(resolve=>child.once("exit",resolve));child.kill("SIGTERM");await exit;}
    await rm(root,{recursive:true,force:true});
  }
});
