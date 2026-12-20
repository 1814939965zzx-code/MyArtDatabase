import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile, readdir, mkdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../server/db.js";
import { createLocalDiskStore } from "../server/storage.js";
import { createMaintenance } from "../server/maintenance.js";
import { createBackupJobs } from "../server/backup-jobs.js";
import { dataEpoch } from "../server/data-epoch.js";
import { fingerprint } from "../server/backup-import.js";
import { exportBackup } from "../server/backup-export.js";
import { extractArchive, hashFile, writeArchive } from "../server/backup-archive.js";
import { spawn } from "node:child_process";
import yazl from "yazl";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";

async function instance(root,name){
  const dbPath=path.join(root,name+".sqlite"),mediaRoot=path.join(root,name+"-media"),jobsRoot=path.join(root,name+"-jobs");
  const db=openDatabase(dbPath);const store=createLocalDiskStore({root:mediaRoot});
  const maintenance=createMaintenance(()=>dataEpoch(db));
  const jobs=createBackupJobs({root:jobsRoot,mediaRoot,maintenance,db,dbPath,reserveBytes:0,transcodes:{pause:()=>()=>{},waitForIdle:async()=>{}}});await jobs.ready;
  return {db,dbPath,mediaRoot,jobsRoot,store,maintenance,jobs};
}
async function asset(i,id,color){
  const bytes=await sharp({create:{width:32,height:24,channels:3,background:color}}).png().toBuffer();const f=await i.store.put(bytes,"image/png");
  i.db.prepare("INSERT INTO assets(id,name,file_name,storage_key,thumbnail_key,sha256,file_size,mime_type,width,height) VALUES(?,?,?,?,?,?,?,?,?,?)").run(id,id,id+".png",f.id,f.id,f.sha256,f.size,"image/png",32,24);
}
async function upload(i,archive,key){
  const job=await i.jobs.receiveImport(key,new Request("http://test",{method:"POST",headers:{"Content-Type":"application/zip"},body:await readFile(archive)}));await i.jobs.waitForIdle();
  const current=i.jobs.get(job.id);assert.equal(current.state,"awaiting_confirmation",JSON.stringify(current));return current;
}
const choices=(job,action="copy")=>({reportVersion:job.report.version,projects:job.report.projects.map(p=>({id:p.id,action,targetId:p.candidates[0]?.id})),includeOrphans:true});

test("导出排除凭据公告回收站；跨实例导入、共享去重、Frame及Page映射与安全覆盖",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-transfer-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");
    a.db.exec("INSERT INTO projects(id,name,archived_at) VALUES('p','归档项目',CURRENT_TIMESTAMP);INSERT INTO users(id,username,password_hash,role) VALUES('secret','secret-user','secret-password','admin');INSERT INTO app_settings(key,value) VALUES('announcement.login.text','do-not-export-announcement')");
    await asset(a,"image","red");await asset(a,"trash","blue");a.db.exec("UPDATE assets SET deleted_at=CURRENT_TIMESTAMP WHERE id='trash';INSERT INTO project_assets(project_id,asset_id) VALUES('p','image'),('p','trash');INSERT INTO canvases(id,project_id,name,frames) VALUES('c','p','画板','[{\"id\":\"frame\",\"name\":\"F\",\"x\":0,\"y\":0,\"width\":100,\"height\":100}]');INSERT INTO canvas_items(id,canvas_id,asset_id,parent_frame_id,x,y,width,height) VALUES('ci','c','image','frame',1,2,30,40);INSERT INTO preview_pages(id,project_id,name,selected_axes) VALUES('page','p','维度页','[\"d\"]');INSERT INTO preview_dimensions(id,page_id,left_label,right_label,sort_order) VALUES('d','page','左','右',0);INSERT INTO preview_page_assets(page_id,project_id,asset_id,like_rating) VALUES('page','p','image',5);INSERT INTO preview_dimension_values(page_id,asset_id,dimension_id,value) VALUES('page','image','d',700)");
    a.db.prepare("UPDATE preview_dimensions SET description=? WHERE id='d'").run("历史维度说明：保留完整内容");
    a.db.exec("INSERT INTO canvas_items(id,canvas_id,type,parent_frame_id,x,y,width,height) VALUES('historical-orphan','c','shape','removed-frame',99,88,20,30)");
    const job=a.jobs.startExport("export-test-1",{type:"projects",projectIds:["p"]});await a.jobs.waitForIdle();assert.equal(a.jobs.get(job.id).state,"completed",JSON.stringify(a.jobs.get(job.id)));
    const raw=new DatabaseSync(path.join(a.jobsRoot,job.id,"db.sqlite"),{readOnly:true});
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM assets").get().n,1);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('users','sessions','app_settings','runtime_state')").get().n,0);raw.close();
    const bytes=await readFile(path.join(a.jobsRoot,job.id,"db.sqlite"));assert.equal(bytes.includes(Buffer.from("secret-password")),false);
    let imported=await upload(b,a.jobs.file(job.id),"upload-test-1");const epoch=dataEpoch(b.db);
    assert.equal(imported.summary.warnings.detachedFrameItems,1);
    assert.equal(a.db.prepare("SELECT parent_frame_id FROM canvas_items WHERE id='historical-orphan'").get().parent_frame_id,"removed-frame","导出和校验不能修改源记录");
    b.jobs.apply(imported.id,choices(imported));await b.jobs.waitForIdle();assert.equal(b.jobs.get(imported.id).state,"completed",JSON.stringify(b.jobs.get(imported.id)));
    assert.notEqual(dataEpoch(b.db),epoch);assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM assets").get().n,1);
    const canvas=b.db.prepare("SELECT * FROM canvases").get(),item=b.db.prepare("SELECT * FROM canvas_items").get();assert.equal(item.parent_frame_id,JSON.parse(canvas.frames)[0].id);
    const page=b.db.prepare("SELECT * FROM preview_pages").get();assert.equal(JSON.parse(page.selected_axes)[0],b.db.prepare("SELECT id FROM preview_dimensions").get().id);
    assert.equal(b.db.prepare("SELECT value FROM preview_dimension_values").get().value,700);
    assert.equal(b.db.prepare("SELECT description FROM preview_dimensions").get().description,"历史维度说明：保留完整内容");
    const detached=b.db.prepare("SELECT parent_frame_id,x,y,width,height FROM canvas_items WHERE type='shape'").get();assert.deepEqual({...detached},{parent_frame_id:null,x:99,y:88,width:20,height:30});
    b.db.prepare("INSERT INTO app_settings(key,value) VALUES('announcement.global.text','keep-me')").run();
    imported=await upload(b,a.jobs.file(job.id),"upload-test-2");assert.equal(imported.report.duplicateCount,1);
    b.jobs.apply(imported.id,choices(imported,"overwrite"));await b.jobs.waitForIdle();assert.equal(b.jobs.get(imported.id).state,"completed",JSON.stringify(b.jobs.get(imported.id)));
    assert.ok(b.jobs.get(imported.id).beforeUrl);assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM assets").get().n,2,"再次导入会新建独立素材记录并复用底层文件");
    assert.equal(b.jobs.get(imported.id).result.newAssets,1);assert.equal(b.jobs.get(imported.id).result.reusedAssets,1);
    assert.equal(b.db.prepare("SELECT description FROM preview_dimensions").get().description,"历史维度说明：保留完整内容");
    assert.equal(b.db.prepare("SELECT value FROM app_settings WHERE key='announcement.global.text'").get().value,"keep-me");
    const again=b.jobs.apply(imported.id,choices(imported,"overwrite"));assert.equal(again.state,"completed");
    assert.equal(b.maintenance.snapshot().active,false);
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});

test("部分跳过只导所需素材；同内容素材保留独立记录并复用原文件；再次导出仍完整；全部跳过零写入",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-skip-"));let a,b,c;
  try{
    a=await instance(root,"a");b=await instance(root,"b");c=await instance(root,"c");
    a.db.exec("INSERT INTO projects(id,name) VALUES('A','A'),('B','B')");
    await asset(a,"shared","red");await asset(a,"only-A","green");await asset(a,"duplicate-A","green");await asset(a,"only-B","blue");await asset(a,"orphan","yellow");
    a.db.exec("INSERT INTO project_assets(project_id,asset_id) VALUES('A','shared'),('B','shared'),('A','only-A'),('A','duplicate-A'),('B','only-B')");
    await asset(b,"existing","red");b.db.exec("UPDATE assets SET deleted_at=CURRENT_TIMESTAMP WHERE id='existing'");
    const exported=a.jobs.startExport("skip-export",{type:"all"});await a.jobs.waitForIdle();assert.equal(a.jobs.get(exported.id).state,"completed");
    const job=await upload(b,a.jobs.file(exported.id),"skip-upload-1");
    const decision={reportVersion:job.report.version,projects:[{id:"A",action:"copy"},{id:"B",action:"skip"}],includeOrphans:false};
    const preview=b.jobs.preview(job.id,decision);assert.equal(preview.assetCount,3);assert.equal(preview.trashedCount,1);assert.equal(preview.newAssetCount,3);assert.equal(preview.reusedCount,2);
    b.jobs.apply(job.id,decision);await b.jobs.waitForIdle();assert.equal(b.jobs.get(job.id).state,"completed",JSON.stringify(b.jobs.get(job.id)));
    assert.deepEqual(b.db.prepare("SELECT name FROM projects").all().map(p=>p.name),["A"]);
    const importedResult=b.jobs.get(job.id).result;
    assert.equal(importedResult.newAssets,3);assert.equal(importedResult.reusedAssets,2);
    assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM assets").get().n,4,"一条回收站旧素材加三条新素材记录");
    assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM assets WHERE deleted_at IS NULL").get().n,3);
    assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM project_assets").get().n,3);
    assert.deepEqual(b.db.prepare("SELECT a.name FROM project_assets pa JOIN assets a ON a.id=pa.asset_id WHERE pa.project_id='A' ORDER BY a.name").all().map(r=>r.name),["duplicate-A","only-A","shared"]);
    const green=b.db.prepare("SELECT storage_key FROM assets WHERE name IN ('only-A','duplicate-A') ORDER BY name").all();
    assert.notEqual(green[0].storage_key,green[1].storage_key);const greenStats=await Promise.all(green.map(row=>stat(path.join(b.mediaRoot,"blobs",row.storage_key))));
    assert.equal(greenStats[0].ino,greenStats[1].ino);assert.equal(greenStats[0].dev,greenStats[1].dev);
    const redOld=b.db.prepare("SELECT storage_key FROM assets WHERE name='existing'").get().storage_key;const redNew=b.db.prepare("SELECT storage_key FROM assets WHERE name='shared'").get().storage_key;
    assert.notEqual(redOld,redNew);const redStats=await Promise.all([redOld,redNew].map(key=>stat(path.join(b.mediaRoot,"blobs",key))));assert.equal(redStats[0].ino,redStats[1].ino);
    assert.ok(b.db.prepare("SELECT deleted_at FROM assets WHERE id='existing'").get().deleted_at);
    const skipped=await upload(b,a.jobs.file(exported.id),"skip-upload-2");const before=fingerprint(b.db),epoch=dataEpoch(b.db);
    b.jobs.apply(skipped.id,choices(skipped,"skip"));assert.equal(b.jobs.get(skipped.id).result.noChanges,true);
    assert.equal(fingerprint(b.db),before);assert.equal(dataEpoch(b.db),epoch);assert.equal(b.maintenance.snapshot().active,false);
    const reexport=b.jobs.startExport("linked-reexport",{type:"all"});await b.jobs.waitForIdle();assert.equal(b.jobs.get(reexport.id).state,"completed");
    const recopy=await upload(c,b.jobs.file(reexport.id),"linked-reupload");assert.equal(recopy.report.assetCount,3);
    c.jobs.apply(recopy.id,choices(recopy));await c.jobs.waitForIdle();assert.equal(c.jobs.get(recopy.id).result.newAssets,3);assert.equal(c.jobs.get(recopy.id).result.reusedAssets,1);
    assert.equal(c.jobs.get(recopy.id).state,"completed");assert.deepEqual(c.db.prepare("SELECT name FROM assets ORDER BY name").all().map(r=>r.name),["duplicate-A","only-A","shared"]);
    const cgreen=c.db.prepare("SELECT storage_key FROM assets WHERE name IN ('only-A','duplicate-A') ORDER BY name").all();const cgreenStats=await Promise.all(cgreen.map(row=>stat(path.join(c.mediaRoot,"blobs",row.storage_key))));
    assert.notEqual(cgreen[0].storage_key,cgreen[1].storage_key);assert.equal(cgreenStats[0].ino,cgreenStats[1].ino);
    await b.store.remove(green[0].storage_key);await stat(path.join(b.mediaRoot,"blobs",green[1].storage_key));
  }finally{a?.db.close();b?.db.close();c?.db.close();await rm(root,{recursive:true,force:true});}
});

test("过期对比拒绝覆盖，重新对比后才可执行",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-report-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");a.db.exec("INSERT INTO projects(id,name) VALUES('p','P')");
    const ex=a.jobs.startExport("report-export",{type:"all"});await a.jobs.waitForIdle();const job=await upload(b,a.jobs.file(ex.id),"report-upload");
    b.db.exec("INSERT INTO projects(id,name) VALUES('other','Other')");assert.throws(()=>b.jobs.apply(job.id,choices(job)),e=>e.code==="IMPORT_REPORT_STALE");
    const updated=b.jobs.recheck(job.id);assert.notEqual(updated.report.version,job.report.version);b.jobs.apply(job.id,choices(updated));await b.jobs.waitForIdle();assert.equal(b.jobs.get(job.id).state,"completed");
    assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM projects").get().n,2);
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});

test("排空期间目标变化会解除维护并允许重新对比，不沿用旧确认",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-drain-report-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");a.db.exec("INSERT INTO projects(id,name) VALUES('p','P')");
    const ex=a.jobs.startExport("drain-export",{type:"all"});await a.jobs.waitForIdle();const job=await upload(b,a.jobs.file(ex.id),"drain-upload");
    const release=b.maintenance.admit();b.jobs.apply(job.id,choices(job));assert.equal(b.maintenance.snapshot().active,true);
    b.db.exec("INSERT INTO projects(id,name) VALUES('other','Other')");release();await b.jobs.waitForIdle();
    assert.equal(b.maintenance.snapshot().active,false);assert.equal(b.jobs.get(job.id).errorCode,"IMPORT_REPORT_STALE");
    const fresh=b.jobs.recheck(job.id);b.jobs.apply(job.id,choices(fresh));await b.jobs.waitForIdle();assert.equal(b.jobs.get(job.id).state,"completed");
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});

test("空库完整导出导入零写入，正式媒体缺文件时导出失败且不残留维护",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-empty-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");const ex=a.jobs.startExport("empty-export",{type:"all"});await a.jobs.waitForIdle();
    const job=await upload(b,a.jobs.file(ex.id),"empty-upload");const epoch=dataEpoch(b.db);b.jobs.apply(job.id,choices(job));assert.equal(b.jobs.get(job.id).result.noChanges,true);assert.equal(dataEpoch(b.db),epoch);
    a.db.exec("INSERT INTO assets(id,name,file_name,storage_key) VALUES('missing','正式缺文件','missing.png','missing')");
    const bad=a.jobs.startExport("missing-export",{type:"all"});await a.jobs.waitForIdle();assert.equal(a.jobs.get(bad.id).state,"failed");assert.equal(a.maintenance.snapshot().active,false);assert.throws(()=>a.jobs.file(bad.id));
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});

test("图片缩略图字段为空、缩略图文件丢失均不能导出，缺少缩略图的包也不能通过校验",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-thumbnail-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");await asset(a,"image","red");
    const original=a.db.prepare("SELECT thumbnail_key FROM assets WHERE id='image'").get().thumbnail_key;
    const good=a.jobs.startExport("thumb-good-export",{type:"all"});await a.jobs.waitForIdle();assert.equal(a.jobs.get(good.id).state,"completed");
    const dir=path.join(root,"unpacked");await extractArchive(a.jobs.file(good.id),dir,{maxBytes:10*1024**2});
    a.db.prepare("UPDATE assets SET thumbnail_key=NULL WHERE id='image'").run();
    const noField=a.jobs.startExport("thumb-null-export",{type:"all"});await a.jobs.waitForIdle();assert.equal(a.jobs.get(noField.id).state,"failed");assert.match(a.jobs.get(noField.id).errorMessage,/缩略图/);
    a.db.prepare("UPDATE assets SET thumbnail_key=? WHERE id='image'").run(original);
    const thumbFile=path.join(a.mediaRoot,"thumbs",original),thumbBytes=await readFile(thumbFile);await rm(thumbFile);
    const noFile=a.jobs.startExport("thumb-missing-export",{type:"all"});await a.jobs.waitForIdle();assert.equal(a.jobs.get(noFile.id).state,"failed");assert.match(a.jobs.get(noFile.id).errorMessage,/缺失或不可读/);
    await writeFile(thumbFile,thumbBytes);
    const db=new DatabaseSync(path.join(dir,"db.sqlite"));db.prepare("UPDATE assets SET thumbnail_key=NULL WHERE id='image'").run();db.close();
    const manifest=JSON.parse(await readFile(path.join(dir,"manifest.json"),"utf8"));manifest.files=manifest.files.filter(f=>f.path!==`media/thumbs/${original}`);Object.assign(manifest.files.find(f=>f.path==="db.sqlite"),await hashFile(path.join(dir,"db.sqlite")));await writeFile(path.join(dir,"manifest.json"),JSON.stringify(manifest));
    const archive=path.join(root,"missing-thumbnail.zip");await writeArchive(archive,[{path:"manifest.json",file:path.join(dir,"manifest.json")},...manifest.files.map(f=>({path:f.path,file:path.join(dir,...f.path.split("/"))}))]);
    const rejected=await b.jobs.receiveImport("thumb-reject-upload",new Request("http://test",{method:"POST",headers:{"Content-Type":"application/zip"},body:await readFile(archive)}));await b.jobs.waitForIdle();
    assert.equal(b.jobs.get(rejected.id).state,"failed");assert.match(b.jobs.get(rejected.id).errorMessage,/缩略图/);assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM assets").get().n,0);assert.equal(b.maintenance.snapshot().active,false);
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});

test("导出中间库不复制账号表，退出中断后不留账号快照且清理业务临时库",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-export-temp-"));let a;
  try{
    a=await instance(root,"a");a.db.exec("INSERT INTO users(id,username,password_hash,role) VALUES('secret','secret','secret-password-hash','admin');INSERT INTO app_settings(key,value) VALUES('secret-setting','do-not-leak');INSERT INTO projects(id,name) VALUES('p','P')");await asset(a,"image","red");
    const dir=path.join(root,"direct-export");let checkpointSeen=false;
    await assert.rejects(exportBackup({dbPath:a.dbPath,mediaRoot:a.mediaRoot,directory:dir,scope:{type:"all"},reserveBytes:0,checkpoint:async stage=>{
      if(stage!=="business_copied")return;checkpointSeen=true;
      assert.equal((await readdir(dir)).includes("snapshot.sqlite"),false);
      const temp=new DatabaseSync(path.join(dir,"cleaned.sqlite"),{readOnly:true});
      try{assert.equal(temp.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('users','sessions','api_tokens','app_settings')").get().n,0);}finally{temp.close();}
      const bytes=await readFile(path.join(dir,"cleaned.sqlite"));assert.equal(bytes.includes(Buffer.from("secret-password-hash")),false);assert.equal(bytes.includes(Buffer.from("do-not-leak")),false);
      throw new Error("stop-after-copy");
    }}),/stop-after-copy/);
    assert.equal(checkpointSeen,true);assert.equal((await readdir(dir)).includes("cleaned.sqlite"),false);
  }finally{a?.db.close();await rm(root,{recursive:true,force:true});}
});

test("重启接回已完整发布的导出包，并清理旧版本遗留的导出临时库",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-export-adopt-"));let a;
  try{
    a=await instance(root,"a");a.db.exec("INSERT INTO projects(id,name) VALUES('p','P')");
    const ex=a.jobs.startExport("adopt-export-1",{type:"all"});await a.jobs.waitForIdle();assert.equal(a.jobs.get(ex.id).state,"completed");
    const recordPath=path.join(a.jobsRoot,`${ex.id}.json`),record=JSON.parse(await readFile(recordPath,"utf8"));record.state="exporting";record.stage="exporting";delete record.summary;await writeFile(recordPath,JSON.stringify(record));
    await writeFile(path.join(a.jobsRoot,ex.id,"snapshot.sqlite"),"legacy sensitive copy");
    const gate=createMaintenance();const recovered=createBackupJobs({root:a.jobsRoot,mediaRoot:a.mediaRoot,maintenance:gate,db:a.db,dbPath:a.dbPath,reserveBytes:0,transcodes:{pause:()=>()=>{},waitForIdle:async()=>{}}});await recovered.ready;
    const job=recovered.get(ex.id);assert.equal(job.state,"completed");assert.ok(job.downloadUrl);assert.equal(job.summary.counts.projects,1);assert.equal(gate.snapshot().active,false);
    assert.equal((await readdir(path.join(a.jobsRoot,ex.id))).includes("snapshot.sqlite"),false);assert.ok((await readFile(recovered.file(ex.id))).length>0);
  }finally{a?.db.close();await rm(root,{recursive:true,force:true});}
});

test("大表扫描分页遍历完整，避免 Node 23 迭代期间语句被回收",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-iterate-"));let a;
  try{
    a=await instance(root,"a");const insert=a.db.prepare("INSERT INTO assets(id,name,file_name) VALUES(?,?,?)");
    a.db.exec("BEGIN");for(let i=0;i<10000;i++)insert.run(`bulk-${i}`,`bulk ${i}`,`bulk-${i}.bin`);a.db.exec("COMMIT");
    const before=fingerprint(a.db);assert.match(before,/^[a-f0-9]{64}$/);
    a.db.prepare("UPDATE assets SET name='changed-last' WHERE id='bulk-9999'").run();
    assert.notEqual(fingerprint(a.db),before,"遍历不能提前结束或漏掉尾部记录");
  }finally{a?.db.close();await rm(root,{recursive:true,force:true});}
});

test("导入应用失败时保留真实错误，不被回滚结果覆盖",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-import-cause-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");a.db.exec("INSERT INTO projects(id,name) VALUES('p','P')");await asset(a,"image","red");a.db.prepare("INSERT INTO project_assets(project_id,asset_id) VALUES('p','image')").run();
    const storageKey=a.db.prepare("SELECT storage_key FROM assets WHERE id='image'").get().storage_key;
    const ex=a.jobs.startExport("cause-export-1",{type:"all"});await a.jobs.waitForIdle();const job=await upload(b,a.jobs.file(ex.id),"cause-upload-1");
    await writeFile(path.join(b.jobsRoot,job.id,"extracted","media","blobs",storageKey),Buffer.from("tampered-after-validation"));
    b.jobs.apply(job.id,choices(job));await b.jobs.waitForIdle();const failed=b.jobs.get(job.id);
    assert.equal(failed.state,"failed");assert.equal(failed.errorCode,"BACKUP_INVALID");assert.match(failed.errorMessage,/已校验媒体在导入前发生变化/);
    assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM assets").get().n,0);assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM projects").get().n,0);assert.equal(b.maintenance.snapshot().active,false);
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});

test("导入提交遇到并发读事务会等待锁释放，不因默认零超时失败",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-busy-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");a.db.exec("INSERT INTO projects(id,name) VALUES('p','P')");
    const ex=a.jobs.startExport("busy-export-1",{type:"all"});await a.jobs.waitForIdle();const job=await upload(b,a.jobs.file(ex.id),"busy-upload-1");
    const blocker=new DatabaseSync(b.dbPath,{readOnly:true});blocker.exec("BEGIN");blocker.prepare("SELECT COUNT(*) AS n FROM assets").get();
    let released=false,releasing=false;
    const release=()=>{if(released)return;released=true;clearInterval(timer);blocker.exec("COMMIT");blocker.close();};
    const timer=setInterval(()=>{const state=b.jobs.get(job.id)?.state;if(state==="applying"&&!releasing){releasing=true;setTimeout(release,100);}else if(state==="failed"||state==="completed")release();},2);
    b.jobs.apply(job.id,choices(job));await b.jobs.waitForIdle();clearInterval(timer);if(!released)release();
    assert.equal(b.jobs.get(job.id).state,"completed",JSON.stringify(b.jobs.get(job.id)));assert.equal(released,true);
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});

test("v9旧包缺说明列仍可导入v10，转换只写校验副本且不导入迁移日志",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-old-package-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");
    a.db.exec("INSERT INTO projects(id,name) VALUES('p','旧项目');INSERT INTO preview_pages(id,project_id,name) VALUES('page','p','旧Page');INSERT INTO preview_dimensions(id,page_id,left_label,right_label,sort_order) VALUES('d','page','左','右',0);ALTER TABLE preview_dimensions DROP COLUMN description;PRAGMA user_version=9");
    await asset(a,"old-image","red");a.db.exec("INSERT INTO project_assets(project_id,asset_id) VALUES('p','old-image')");
    const ex=a.jobs.startExport("old-schema-export",{type:"all"});await a.jobs.waitForIdle();assert.equal(a.jobs.get(ex.id).state,"completed");
    const job=await upload(b,a.jobs.file(ex.id),"old-schema-upload");
    assert.equal(job.summary.sourceSchemaVersion,9);assert.equal(job.summary.schemaVersion,10);
    b.jobs.apply(job.id,choices(job));await b.jobs.waitForIdle();assert.equal(b.jobs.get(job.id).state,"completed");
    assert.equal(b.db.prepare("SELECT description FROM preview_dimensions").get().description,"");
    assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get().n,1);
    assert.equal(a.db.prepare("PRAGMA user_version").get().user_version,9);
    const manifest=JSON.parse(await readFile(path.join(a.jobsRoot,ex.id,"manifest.json"),"utf8"));assert.equal(manifest.schemaVersion,9);
    const packaged=new DatabaseSync(path.join(a.jobsRoot,ex.id,"db.sqlite"),{readOnly:true});assert.equal(packaged.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='schema_migrations'").get().n,0);packaged.close();
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});

test("导入忽略历史遗留的孤儿维度值并保留对应项目的有效值",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-orphan-value-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");
    a.db.exec("INSERT INTO projects(id,name) VALUES('p','P');INSERT INTO project_dimensions(id,project_id,left_label,right_label,sort_order) VALUES('d','p','左','右',0)");
    await asset(a,"kept","red");await asset(a,"orphan","blue");
    a.db.exec("INSERT INTO project_assets(project_id,asset_id) VALUES('p','kept');INSERT INTO asset_dimension_values(project_id,asset_id,dimension_id,value) VALUES('p','kept','d',620),('p','orphan','d',500)");
    const ex=a.jobs.startExport("orphan-export-1",{type:"all"});await a.jobs.waitForIdle();const job=await upload(b,a.jobs.file(ex.id),"orphan-upload-1");
    assert.equal(job.summary.warnings.droppedLegacyDimensionValues,1);assert.equal(job.summary.counts.asset_dimension_values,1,"有效维度值不能被删");
    b.jobs.apply(job.id,choices(job));await b.jobs.waitForIdle();assert.equal(b.jobs.get(job.id).state,"completed",JSON.stringify(b.jobs.get(job.id)));
    assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM assets").get().n,2,"孤儿素材仍作为全局素材保留");
    assert.deepEqual(b.db.prepare("SELECT a.name,v.value FROM asset_dimension_values v JOIN assets a ON a.id=v.asset_id").all().map(r=>({...r})),[{name:"kept",value:620}]);
    assert.equal(a.db.prepare("SELECT COUNT(*) AS n FROM asset_dimension_values").get().n,2,"迁移容错只作用于目标副本，不改源库");
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});

test("ZIP拒绝重复路径、符号链接、过高压缩比与路径穿越",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-zip-"));
  const pack=async(name,add)=>{const file=path.join(root,name+".zip"),zip=new yazl.ZipFile();const done=pipeline(zip.outputStream,createWriteStream(file));add(zip);zip.end({forceZip64Format:true});await done;return file;};
  try{
    const duplicate=await pack("duplicate",zip=>{zip.addBuffer(Buffer.from("{}"),"manifest.json");zip.addBuffer(Buffer.from("{}"),"manifest.json");});
    await assert.rejects(extractArchive(duplicate,path.join(root,"d"),{maxBytes:100000}));
    const symlink=await pack("link",zip=>zip.addBuffer(Buffer.from("/etc/passwd"),"media/blobs/link",{mode:0o120777}));
    await assert.rejects(extractArchive(symlink,path.join(root,"l"),{maxBytes:100000}));
    const bomb=await pack("ratio",zip=>zip.addBuffer(Buffer.alloc(4*1024**2),"db.sqlite"));
    await assert.rejects(extractArchive(bomb,path.join(root,"b"),{maxBytes:10*1024**2}));
    const traversal=await pack("path",zip=>zip.addBuffer(Buffer.from("x"),"media/blobs/key"));const raw=await readFile(traversal),from=Buffer.from("media/blobs/key"),to=Buffer.from("../outside.key");
    for(let at=raw.indexOf(from);at>=0;at=raw.indexOf(from,at+from.length))to.copy(raw,at);await writeFile(traversal,raw);
    await assert.rejects(extractArchive(traversal,path.join(root,"p"),{maxBytes:100000}));
    assert.equal((await readdir(root)).includes("outside.key"),false);
  }finally{await rm(root,{recursive:true,force:true});}
});

test("数据库包即使哈希正确，也拒绝额外触发器且不改目标业务库",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-untrusted-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");const ex=a.jobs.startExport("untrusted-export",{type:"all"});await a.jobs.waitForIdle();
    const dir=path.join(root,"edited");await extractArchive(a.jobs.file(ex.id),dir,{maxBytes:10*1024**2});
    const modified=new DatabaseSync(path.join(dir,"db.sqlite"));modified.exec("CREATE TRIGGER unwanted AFTER INSERT ON projects BEGIN UPDATE projects SET name='changed'; END");modified.close();
    const manifest=JSON.parse(await readFile(path.join(dir,"manifest.json"),"utf8"));Object.assign(manifest.files.find(f=>f.path==="db.sqlite"),await hashFile(path.join(dir,"db.sqlite")));await writeFile(path.join(dir,"manifest.json"),JSON.stringify(manifest));
    const archive=path.join(root,"untrusted.zip");await writeArchive(archive,[{path:"manifest.json",file:path.join(dir,"manifest.json")},...manifest.files.map(f=>({path:f.path,file:path.join(dir,...f.path.split("/"))}))]);
    const before=fingerprint(b.db);const job=await b.jobs.receiveImport("untrusted-upload",new Request("http://test",{method:"POST",headers:{"Content-Type":"application/zip"},body:await readFile(archive)}));await b.jobs.waitForIdle();
    assert.equal(b.jobs.get(job.id).state,"failed");assert.equal(fingerprint(b.db),before);assert.equal(b.maintenance.snapshot().active,false);
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});

for(const crashAt of ["media_published","database_committed"])test(`进程在${crashAt}直接退出，重启按事务标记回收或完成且不误删`,async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"artdb-crash-"));let a,b;
  try{
    a=await instance(root,"a");b=await instance(root,"b");a.db.exec("INSERT INTO projects(id,name) VALUES('p','P')");await asset(a,"image","red");a.db.exec("INSERT INTO project_assets(project_id,asset_id) VALUES('p','image')");
    const ex=a.jobs.startExport("crash-export",{type:"all"});await a.jobs.waitForIdle();const job=await upload(b,a.jobs.file(ex.id),"crash-upload");
    const code=`import {openDatabase} from ${JSON.stringify(new URL('../server/db.js',import.meta.url).href)};import {createBackupJobs} from ${JSON.stringify(new URL('../server/backup-jobs.js',import.meta.url).href)};import {createMaintenance} from ${JSON.stringify(new URL('../server/maintenance.js',import.meta.url).href)};const cfg=JSON.parse(process.env.TEST_CONFIG);const db=openDatabase(cfg.dbPath);const jobs=createBackupJobs({...cfg,db,maintenance:createMaintenance(),transcodes:{pause:()=>()=>{},waitForIdle:async()=>{}},checkpoint:async stage=>{if(stage===process.env.CRASH_AT)process.exit(17)}});await jobs.ready;jobs.apply(process.env.JOB_ID,JSON.parse(process.env.DECISIONS));await jobs.waitForIdle();process.exit(18);`;
    const child=spawn(process.execPath,["--input-type=module","-"],{env:{...process.env,CRASH_AT:crashAt,JOB_ID:job.id,DECISIONS:JSON.stringify(choices(job)),TEST_CONFIG:JSON.stringify({root:b.jobsRoot,mediaRoot:b.mediaRoot,dbPath:b.dbPath,reserveBytes:0})},windowsHide:true,stdio:["pipe","pipe","pipe"]});
    child.stdin.end(code);let error="";child.stderr.on("data",b=>error+=b);const exit=await new Promise(resolve=>child.on("exit",resolve));assert.equal(exit,17,error);
    const maintenance=createMaintenance();const recovered=createBackupJobs({root:b.jobsRoot,mediaRoot:b.mediaRoot,db:b.db,dbPath:b.dbPath,reserveBytes:0,maintenance,transcodes:{pause:()=>()=>{},waitForIdle:async()=>{}}});await recovered.ready;
    assert.equal(maintenance.snapshot().active,false,JSON.stringify(recovered.get(job.id)));
    assert.equal(recovered.get(job.id).state,crashAt==="media_published"?"failed":"completed");
    assert.equal(b.db.prepare("SELECT COUNT(*) AS n FROM assets").get().n,crashAt==="media_published"?0:1);
    const blobs=await readdir(path.join(b.mediaRoot,"blobs"));assert.equal(blobs.length,crashAt==="media_published"?0:1);
    if(blobs.length){const row=b.db.prepare("SELECT sha256 FROM assets").get();assert.equal((await hashFile(path.join(b.mediaRoot,"blobs",blobs[0]))).sha256,row.sha256);}
  }finally{a?.db.close();b?.db.close();await rm(root,{recursive:true,force:true});}
});
