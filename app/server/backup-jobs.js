import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, unlinkSync } from "node:fs";
import { statfs } from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream, constants as fsConstants } from "node:fs";
import { mkdir, open, stat, link, unlink, rm, copyFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { DATABASE_SCHEMA_VERSION, LEGACY_SCHEMA_VERSION } from "./db-migrations.js";
import { buildReport, importPlan, fingerprint } from "./backup-import.js";
import { requiresThumbnail } from "./backup-export.js";
import { fail, KEY, hashFile, freeBytes, requireSpace, syncFile, syncDirectory } from "./backup-archive.js";
import { BACKUP_DEFAULTS, BACKUP_FORMAT, BACKUP_FORMAT_VERSION, JOB_STATES, TERMINAL_STATES } from "../shared/backup-contracts.js";

const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const timestamp = () => new Date().toISOString();

function durableWrite(file, value) {
  const temp = `${file}.tmp`;
  const fd = openSync(temp, "w", 0o600);
  try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file);
  // Directory fsync is supported on Linux; Windows denies opening directories.
  let dir;
  try { dir = openSync(path.dirname(file), "r"); fsyncSync(dir); }
  catch (error) { if (process.platform !== "win32" || !["EPERM", "EACCES", "EISDIR", "EINVAL"].includes(error.code)) throw error; }
  finally { if (dir !== undefined) closeSync(dir); }
}

export function createBackupJobs({root,mediaRoot,maintenance,transcodes,db,dbPath,
  retentionDays=BACKUP_DEFAULTS.retentionDays,reserveBytes=BACKUP_DEFAULTS.diskReserveBytes,
  inspectStorage=freeBytes,checkpoint=async()=>{}}) {
  if(!Number.isFinite(retentionDays)||retentionDays<1||!Number.isSafeInteger(reserveBytes)||reserveBytes<0)throw new Error("备份参数无效");
  root=path.resolve(root);mediaRoot=path.resolve(mediaRoot);
  mkdirSync(root,{recursive:true,mode:0o700});mkdirSync(mediaRoot,{recursive:true});
  const jobs=new Map();let running=null;
  const directory=id=>{if(!ID.test(id))throw fail("任务编号无效");return path.join(root,id);};
  const save=job=>{job.updatedAt=timestamp();durableWrite(path.join(root,`${job.id}.json`),job);jobs.set(job.id,job);};
  const view=job=>{
    const {id,kind,state,stage,createdAt,updatedAt,processedBytes,totalBytes,errorCode,errorMessage,result,report,summary}=job;
    return {id,kind,state,stage,createdAt,updatedAt,processedBytes,totalBytes,errorCode,errorMessage:errorCode&&/^E[A-Z_]+$/.test(errorCode)?"任务失败，请检查服务器存储、数据库及运行日志":errorMessage,result,
      ...(report?{report:{...report,targetFingerprint:undefined}}:{}),summary,
      ...(kind==="export"&&state==="completed"?{downloadUrl:`/api/admin/backups/jobs/${id}/file`}:{}),
      ...(job.beforeReady?{beforeUrl:`/api/admin/backups/jobs/${id}/before`}:{}),
      expiresAt:new Date(Date.parse(updatedAt)+retentionDays*86400000).toISOString()};
  };
  const setStage=(job,stage)=>{job.state=job.stage=stage;save(job);if(maintenance.snapshot(true).jobId===job.id)maintenance.stage(job.id,stage);};
  function worker(action,options,job){
    return new Promise((resolve,reject)=>{
      const task=new Worker(new URL("./backup-worker.js",import.meta.url),{workerData:{action,options},execArgv:[]});
      let settled=false,lastSave=0;
      task.on("message",message=>{
        if(message.progress){Object.assign(job,message.progress);if(Date.now()-lastSave>500){lastSave=Date.now();try{save(job);}catch(error){settled=true;void task.terminate();reject(error);}}return;}
        settled=true;if(message.error)reject(fail(message.error.message,message.error.code));else resolve(message.result);
      });
      task.on("error",error=>{settled=true;reject(error);});
      task.on("exit",code=>{if(!settled)reject(new Error(`备份工作线程提前退出 ${code}`));});
    });
  }
  async function removeDir(dir,base){const resolved=path.resolve(dir),parent=path.resolve(base);if(!resolved.startsWith(parent+path.sep)||resolved===parent)throw new Error("非法清理目录");await rm(resolved,{recursive:true,force:true});}
  async function cleanupExportTemps(job){
    for(const name of ["snapshot.sqlite","cleaned.sqlite"]){
      try{await unlink(path.join(directory(job.id),name));}
      catch(error){if(error.code!=="ENOENT")console.error(`[artdatabase] 导出临时文件清理失败 ${job.id}/${name}:`,error);}
    }
  }
  async function adoptFinishedExport(job){
    if(job.state!=="exporting")return false;
    let info;
    try{info=await stat(path.join(directory(job.id),"backup.zip"));}
    catch(error){if(error.code==="ENOENT")return false;throw error;}
    if(!info.isFile()||info.size<=0)return false;
    const manifest=JSON.parse(readFileSync(path.join(directory(job.id),"manifest.json"),"utf8"));
    if(manifest?.format!==BACKUP_FORMAT||manifest.formatVersion!==BACKUP_FORMAT_VERSION||![LEGACY_SCHEMA_VERSION,DATABASE_SCHEMA_VERSION].includes(manifest.schemaVersion)||!Array.isArray(manifest.files)||!manifest.counts)throw fail("已完成导出包的清单无效","RECOVERY_REQUIRED");
    job.summary={counts:manifest.counts,warnings:manifest.warnings??{}};
    job.state=job.stage="completed";delete job.errorCode;delete job.errorMessage;save(job);return true;
  }
  async function cleanup(){
    const cutoff=Date.now()-retentionDays*86400000;
    for(const [id,job] of jobs){
      if(Date.parse(job.updatedAt)>=cutoff||job.state==="recovery_required"||(!TERMINAL_STATES.includes(job.state)&&job.state!=="awaiting_confirmation"))continue;
      await removeDir(directory(id),root);unlinkSync(path.join(root,`${id}.json`));jobs.delete(id);
    }
  }
  const finalPath=f=>{if(!["blobs","thumbs"].includes(f.variant)||!KEY.test(f.key))throw fail("媒体日志无效");return path.join(mediaRoot,f.variant,f.key);};
  const stagePath=(job,f)=>path.join(mediaRoot,".imports",job.id,f.variant,f.key);
  async function reconcile(job,cause=null){
    if(!db||!job.intentVersion)throw fail("任务恢复证据不足","RECOVERY_REQUIRED");
    const commit=db.prepare("SELECT result_json FROM backup_commits WHERE job_id=?").get(job.id);
    for(const f of job.newFiles??[]){
      const file=finalPath(f);let info;try{info=await stat(file);}catch(e){if(e.code==="ENOENT"&&!commit)continue;throw e;}
      const current=await hashFile(file);if(current.sha256!==f.sha256||current.size!==f.size)throw fail("恢复媒体与日志冲突","RECOVERY_REQUIRED");
      if(commit){if(!db.prepare(`SELECT 1 FROM assets WHERE ${f.variant==="blobs"?"storage_key":"thumbnail_key"}=?`).get(f.key))throw fail("提交标记与媒体引用冲突","RECOVERY_REQUIRED");}
      else{
        if(db.prepare("SELECT 1 FROM assets WHERE storage_key=? OR thumbnail_key=?").get(f.key,f.key))throw fail("未提交文件被其他数据引用","RECOVERY_REQUIRED");
        const staged=await stat(stagePath(job,f));if(staged.ino!==info.ino||staged.dev!==info.dev)throw fail("不能证明媒体归属","RECOVERY_REQUIRED");
        await unlink(file);await syncDirectory(path.dirname(file));
      }
    }
    await removeDir(path.join(mediaRoot,".imports",job.id),path.join(mediaRoot,".imports"));
    if(commit){job.result=JSON.parse(commit.result_json);job.state=job.stage="completed";delete job.errorCode;delete job.errorMessage;}
    else{
      job.state=job.stage="failed";
      if(cause){job.errorCode=cause.code??"BACKUP_FAILED";job.errorMessage=cause.message;}
      else{job.errorCode="IMPORT_INTERRUPTED";job.errorMessage="导入未提交，新增文件已安全回收";}
    }
    save(job);
  }
  let invalid=null;
  for(const name of readdirSync(root)){
    if(!name.endsWith(".json")||!ID.test(name.slice(0,-5)))continue;
    try{
      const job=JSON.parse(readFileSync(path.join(root,name),"utf8"));
      if(job.version!==1||`${job.id}.json`!==name||!JOB_STATES.includes(job.state)||!Number.isFinite(Date.parse(job.createdAt))||!Number.isFinite(Date.parse(job.updatedAt)))throw fail("任务记录无效");
      jobs.set(job.id,job);
    }catch{invalid={version:1,id:name.slice(0,-5),kind:"unknown",state:"recovery_required",stage:"recovery_required",createdAt:timestamp(),updatedAt:timestamp(),processedBytes:0,errorCode:"JOB_RECORD_INVALID"};jobs.set(invalid.id,invalid);}
  }
  const unfinished=[...jobs.values()].filter(j=>!TERMINAL_STATES.includes(j.state)&&j.state!=="awaiting_confirmation");
  let resumeRecovery;
  if(unfinished.length){maintenance.begin(unfinished[0].id,"recovery_required");resumeRecovery=transcodes.pause();}
  const ready=(async()=>{
    let blocked=false;
    for(const job of jobs.values())if(job.kind==="export")await cleanupExportTemps(job);
    for(const job of unfinished){
      try{
        if(job.kind==="export"&&await adoptFinishedExport(job)){/* 已完整发布，只是没来得及写完成状态 */}
        else if(job.kind==="maintenance_check"||job.kind==="export"||(job.kind==="import"&&["receiving","validating"].includes(job.state))){job.state=job.stage="failed";job.errorCode="CHECK_INTERRUPTED";save(job);}
        else await reconcile(job);
      }catch{blocked=true;if(job.errorCode!=="JOB_RECORD_INVALID"){job.state=job.stage="recovery_required";job.errorCode="RECOVERY_REQUIRED";save(job);}}
    }
    if(unfinished.length&&!blocked){maintenance.finish(unfinished[0].id);resumeRecovery();}
    await cleanup();
  })();
  function previous(key,kind){
    if(typeof key!=="string"||!/^[A-Za-z0-9_-]{8,80}$/.test(key))throw Object.assign(fail("需要有效的幂等请求编号"),{status:400});
    const found=[...jobs.values()].find(j=>j.key===key);
    if(found&&found.kind!==kind)throw fail("幂等编号已用于另一类任务");return found;
  }
  function available(){if(running||maintenance.snapshot().active)throw Object.assign(fail("已有维护任务正在运行","BACKUP_JOB_BUSY"),{status:409});}
  function create(kind,key,state){const now=timestamp();const job={version:1,id:randomUUID(),kind,key,state,stage:state,createdAt:now,updatedAt:now,processedBytes:0};save(job);return job;}
  function launch(job,work,locked){
    if(locked)maintenance.begin(job.id);
    const resume=locked?transcodes.pause():()=>{};
    running=(async()=>{
      let safe=true;
      try{
        if(locked){await maintenance.waitForIdle();await transcodes.waitForIdle();}
        await work();
      }catch(error){
        console.error(`[artdatabase] 备份任务失败 job=${job.id}:`,error);
        job.errorCode=error.code??"BACKUP_FAILED";job.errorMessage=error.message;
        if(job.kind==="import"&&job.intentVersion){try{await reconcile(job,error);if(error.code==="IMPORT_REPORT_STALE"){delete job.intentVersion;delete job.plan;delete job.newFiles;job.errorCode=error.code;job.errorMessage=error.message;job.state=job.stage="awaiting_confirmation";save(job);}}catch{safe=false;job.state=job.stage="recovery_required";job.errorCode="RECOVERY_REQUIRED";save(job);}}
        else{job.state=job.stage="failed";save(job);}
      }finally{
        if(locked){if(safe){maintenance.finish(job.id);resume();}else maintenance.stage(job.id,"recovery_required");}
      }
    })().catch(error=>{console.error("[artdatabase] 备份任务状态无法保存",error);if(locked)maintenance.stage(job.id,"recovery_required");}).finally(()=>{running=null;});
  }
  const enabled=Boolean(db&&dbPath);
  return {
    ready,config:{retentionDays,reserveBytes,exportEnabled:enabled,importEnabled:enabled},
    list:()=>[...jobs.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,BACKUP_DEFAULTS.recentJobs).map(view),
    get:id=>ID.test(id)&&jobs.has(id)?view(jobs.get(id)):null,
    startCheck(key){const old=previous(key,"maintenance_check");if(old)return view(old);available();const job=create("maintenance_check",key,"waiting_for_quiescence");
      launch(job,async()=>{setStage(job,"checking_storage");const [jobFreeBytes,mediaFreeBytes]=await Promise.all([inspectStorage(root),inspectStorage(mediaRoot)]);
        if(![jobFreeBytes,mediaFreeBytes].every(n=>Number.isFinite(n)&&n>=0))throw fail("无法获取磁盘空间");job.result={jobFreeBytes,mediaFreeBytes,reserveBytes};
        job.state=job.stage=jobFreeBytes>=reserveBytes&&mediaFreeBytes>=reserveBytes?"completed":"failed";if(job.state==="failed")job.errorCode="INSUFFICIENT_DISK_SPACE";save(job);},true);return view(job);},
    startExport(key,scope){const old=previous(key,"export");if(old)return view(old);available();
      if(!enabled)throw Object.assign(fail("导出未开放"),{status:501});
      if(!scope||!["all","projects"].includes(scope.type)||(scope.type==="projects"&&(!Array.isArray(scope.projectIds)||!scope.projectIds.length)))throw fail("备份范围无效");
      const job=create("export",key,"waiting_for_quiescence");job.scope=scope;save(job);
      launch(job,async()=>{setStage(job,"exporting");const result=await worker("export",{dbPath,mediaRoot,directory:directory(job.id),scope,reserveBytes},job);job.summary={counts:result.manifest.counts,warnings:{...result.manifest.warnings,...(result.cleanupError?{cleanupFailed:true}:{})}};job.state=job.stage="completed";save(job);},true);return view(job);},
    async receiveImport(key,request){const old=previous(key,"import");if(old)return view(old);available();if(!enabled)throw Object.assign(fail("导入未开放"),{status:501});
      if(request.headers.get("content-type")?.split(";")[0]!=="application/zip"||!request.body)throw fail("请上传ZIP原始文件");
      const job=create("import",key,"receiving");let resolveReceive;const receipt=new Promise(r=>{resolveReceive=r;});
      launch(job,async()=>{await receipt;},false);
      try{
        await mkdir(directory(job.id),{recursive:true,mode:0o700});const limit=Math.max(0,(await freeBytes(root))-reserveBytes);
        const meter=new Transform({transform(chunk,encoding,callback){job.processedBytes+=chunk.length;if(job.processedBytes>limit)callback(fail("上传超出可用空间","UPLOAD_TOO_LARGE"));else callback(null,chunk);}});
        await pipeline(Readable.fromWeb(request.body),meter,createWriteStream(path.join(directory(job.id),"upload.zip"),{flags:"wx",mode:0o600}));
        await syncFile(path.join(directory(job.id),"upload.zip"));setStage(job,"validating");
      }catch(error){job.errorCode=error.code??"UPLOAD_FAILED";job.errorMessage=error.message;job.state=job.stage="failed";save(job);resolveReceive();return view(job);}
      resolveReceive();await running;
      launch(job,async()=>{
        const result=await worker("validate",{archive:path.join(directory(job.id),"upload.zip"),directory:directory(job.id),reserveBytes},job);
        const validated=result.validated;job.validatedHash=(await hashFile(validated)).sha256;job.manifestHash=result.manifestHash;job.summary={...result};delete job.summary.validated;
        job.report=buildReport(db,validated);job.state=job.stage="awaiting_confirmation";save(job);
      },false);return view(job);
    },
    apply(id,decisions){
      const job=jobs.get(id);if(!job||job.kind!=="import")throw fail("导入任务不存在");
      if(["completed","failed","recovery_required"].includes(job.state)||job.intentVersion)return view(job);
      available();if(job.state!=="awaiting_confirmation")throw fail("任务尚未完成校验");
      const source=new DatabaseSync(path.join(directory(id),"validated.sqlite"),{readOnly:true});let plan;try{plan=importPlan(source,job.report,decisions);}finally{source.close();}
      if(plan.noop){job.state=job.stage="completed";job.result={skippedProjects:job.report.projects.length,noChanges:true};save(job);return view(job);}
      if(fingerprint(db)!==job.report.targetFingerprint)throw Object.assign(fail("目标数据已变化，请重新校验对比","IMPORT_REPORT_STALE"),{status:409});
      job.plan=plan;job.intentVersion=1;job.newFiles=[];setStage(job,"waiting_for_quiescence");
      launch(job,async()=>{
        if(fingerprint(db)!==job.report.targetFingerprint)throw fail("目标数据已变化，请重新生成对比报告","IMPORT_REPORT_STALE");
        const validated=path.join(directory(id),"validated.sqlite");if((await hashFile(validated)).sha256!==job.validatedHash)throw fail("已校验数据发生变化");
        const manifestPath=path.join(directory(id),"extracted","manifest.json");if((await hashFile(manifestPath)).sha256!==job.manifestHash)throw fail("已校验文件清单发生变化");
        const manifest=JSON.parse(readFileSync(manifestPath,"utf8"));const expectedFiles=new Map(manifest.files.map(f=>[f.path,f]));
        if(plan.overwriteIds.length){setStage(job,"backing_up");const before=await worker("export",{dbPath,mediaRoot,directory:path.join(directory(id),"before"),scope:{type:"projects",projectIds:plan.overwriteIds},reserveBytes},job);if(before?.cleanupError)job.summary={...job.summary,warnings:{...job.summary?.warnings,cleanupFailed:true}};job.beforeReady=true;save(job);}
        setStage(job,"staging_media");const input=new DatabaseSync(validated,{readOnly:true});const mediaMap={},contentReps=new Map(),targetRows=new Map(),targetFileInfo=new Map();let reusedAssets=0;
        const targetCandidates=sha=>{if(!targetRows.has(sha))targetRows.set(sha,db.prepare("SELECT storage_key,thumbnail_key FROM assets WHERE sha256=? ORDER BY deleted_at IS NOT NULL,created_at,id").all(sha));return targetRows.get(sha);};
        const targetFile=async file=>{if(!targetFileInfo.has(file)){try{targetFileInfo.set(file,await hashFile(file));}catch{targetFileInfo.set(file,null);}}return targetFileInfo.get(file);};
        const findTargetFile=async(variant,asset,expected)=>{for(const row of targetCandidates(asset.sha256)){const key=variant==="blobs"?row.storage_key:row.thumbnail_key;if(!KEY.test(key??""))continue;const file=path.join(mediaRoot,variant,key);const info=await targetFile(file);if(info?.sha256===expected.sha256&&info.size===expected.size)return file;}return null;};
        try{
          for(const assetId of plan.assetIds){const asset=input.prepare("SELECT * FROM assets WHERE id=?").get(assetId);
            const storageKey=randomUUID(),thumbnailKey=asset.thumbnail_key?randomUUID():null;mediaMap[assetId]={storageKey,thumbnailKey};let reusedBlob=false;
            for(const [variant,oldKey,newKey] of [["blobs",asset.storage_key,storageKey],["thumbs",asset.thumbnail_key,thumbnailKey]]){
              if(!oldKey){if(variant==="thumbs"&&!requiresThumbnail(asset))continue;throw fail("媒体准备不完整");}
              const sourceFile=path.join(directory(id),"extracted","media",variant,oldKey);const expected=expectedFiles.get(`media/${variant}/${oldKey}`);const info=await hashFile(sourceFile);
              if(!expected||expected.sha256!==info.sha256||expected.size!==info.size)throw fail("已校验媒体在导入前发生变化");
              const contentKey=`${variant}|${info.sha256}|${info.size}`;const existingRep=contentReps.get(contentKey)?.stagePath;const rep=existingRep??await findTargetFile(variant,asset,info);
              const file={variant,key:newKey,...info};job.newFiles.push(file);save(job);
              const stage=stagePath(job,file);await mkdir(path.dirname(stage),{recursive:true,mode:0o700});
              if(rep)await link(rep,stage);else{await requireSpace(mediaRoot,info.size,reserveBytes);await copyFile(sourceFile,stage,fsConstants.COPYFILE_EXCL);await syncFile(stage);}
              await mkdir(path.dirname(finalPath(file)),{recursive:true});await link(stage,finalPath(file));await syncDirectory(path.dirname(finalPath(file)));
              contentReps.set(contentKey,{stagePath:stage});if(variant==="blobs"&&rep)reusedBlob=true;
            }
            if(reusedBlob)reusedAssets++;
          }
        }finally{input.close();}
        plan.reusedAssets=reusedAssets;
        await checkpoint("media_published",job);
        setStage(job,"applying");
        job.result=await worker("commit",{dbPath,validated,plan,mediaMap,jobId:id},job);
        await checkpoint("database_committed",job);
        job.result.skippedProjects=job.report.projects.length-plan.selected.length;
        setStage(job,"verifying_result");await reconcile(job);
      },true);return view(job);
    },
    preview(id,decisions){
      const job=jobs.get(id);if(!job?.report||job.state!=="awaiting_confirmation")throw fail("任务不可对比");
      const source=new DatabaseSync(path.join(directory(id),"validated.sqlite"),{readOnly:true});try{
        const plan=importPlan(source,job.report,decisions);const duplicates=[],planned=new Map();
        for(const assetId of plan.assetIds){const a=source.prepare("SELECT name,sha256 FROM assets WHERE id=?").get(assetId);const target=db.prepare("SELECT id,name,deleted_at FROM assets WHERE sha256=? ORDER BY deleted_at IS NOT NULL,created_at LIMIT 1").get(a.sha256);if(target)duplicates.push({sourceId:assetId,name:a.name,targetId:target.id,targetName:target.name,deleted:Boolean(target.deleted_at)});else if(planned.has(a.sha256))duplicates.push({sourceId:assetId,name:a.name,targetName:planned.get(a.sha256),deleted:false,withinPackage:true});else planned.set(a.sha256,a.name);}
        return {assetCount:plan.assetIds.length,newAssetCount:plan.assetIds.length,reusedCount:duplicates.length,trashedCount:duplicates.filter(d=>d.deleted).length,duplicates:duplicates.slice(0,100),allSkipped:plan.noop};
      }finally{source.close();}
    },
    recheck(id){available();const job=jobs.get(id);if(!job||job.kind!=="import"||job.intentVersion)throw fail("任务不能重新对比");job.report=buildReport(db,path.join(directory(id),"validated.sqlite"));job.state=job.stage="awaiting_confirmation";save(job);return view(job);},
    file(id,before=false){const job=jobs.get(id);if(!job||(!before&&(job.kind!=="export"||job.state!=="completed"))||(before&&!job.beforeReady))throw fail("备份包不可下载");return path.join(directory(id),...(before?["before","backup.zip"]:["backup.zip"]));},
    async remove(id){available();const job=jobs.get(id);if(!job||!TERMINAL_STATES.includes(job.state))throw fail("只能清理已安全结束的任务");await removeDir(directory(id),root);unlinkSync(path.join(root,`${id}.json`));jobs.delete(id);},
    waitForIdle:async()=>{await ready;await running;},
  };
}
