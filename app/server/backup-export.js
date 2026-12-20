import { DatabaseSync } from "node:sqlite";
import { mkdir, writeFile, unlink, stat } from "node:fs/promises";
import path from "node:path";
import { BACKUP_TABLES, BACKUP_FORMAT, BACKUP_FORMAT_VERSION } from "../shared/backup-contracts.js";
import { fail, KEY, hashFile, requireSpace, writeArchive } from "./backup-archive.js";

export const columns=(db,table)=>db.prepare(`PRAGMA table_info("${table}")`).all().map(c=>c.name);
export const rows=(db,table)=>db.prepare(`SELECT * FROM "${table}"`).all();
/** Images need a thumbnail even though their transcode status is empty; only unfinished videos may omit it. */
export const requiresThumbnail=asset=>asset.transcode_status==="ready"||!String(asset.mime_type??"").startsWith("video/");
/** Batched rowid iteration avoids Node 23.11's StatementSync iterator GC bug without loading a whole table. */
export function* backupRows(db,table,batchSize=1000){
  let last=null;
  const first=db.prepare(`SELECT rowid AS __backup_rowid, * FROM "${table}" ORDER BY rowid LIMIT ?`);
  const next=db.prepare(`SELECT rowid AS __backup_rowid, * FROM "${table}" WHERE rowid > ? ORDER BY rowid LIMIT ?`);
  for(;;){
    const batch=last===null?first.all(batchSize):next.all(last,batchSize);
    if(!batch.length)return;
    for(const row of batch){last=row.__backup_rowid;delete row.__backup_rowid;yield row;}
    if(batch.length<batchSize)return;
  }
}
export function projectSummary(db,p){
  const count=(sql)=>db.prepare(sql).get(p.id).n;
  const canvasTime=db.prepare("SELECT MAX(updated_at) AS time FROM canvases WHERE project_id=?").get(p.id).time;
  return {assetCount:count("SELECT COUNT(*) AS n FROM project_assets WHERE project_id=?"),
    pageCount:count("SELECT COUNT(*) AS n FROM preview_pages WHERE project_id=?"),
    dimensionCount:count("SELECT COUNT(*) AS n FROM preview_dimensions d JOIN preview_pages p ON p.id=d.page_id WHERE p.project_id=?"),
    canvasCount:count("SELECT COUNT(*) AS n FROM canvases WHERE project_id=?"),
    contentUpdatedAt:[p.updated_at,canvasTime].filter(Boolean).sort().at(-1),
    pageRevision:db.prepare("SELECT COALESCE(SUM(revision),0) AS n FROM preview_pages WHERE project_id=?").get(p.id).n};
}
export function insertRow(db,table,row){const cols=Object.keys(row);db.prepare(`INSERT INTO "${table}" (${cols.map(c=>`"${c}"`).join(",")}) VALUES (${cols.map(()=>"?").join(",")})`).run(...cols.map(c=>row[c]));}

/** Copies only trusted business schemas/rows to a NEW file. Credentials never enter this file. */
export function businessCopy(source,file){
  const dest=new DatabaseSync(file);dest.exec("PRAGMA foreign_keys=OFF;PRAGMA journal_mode=DELETE");
  try{
    for(const table of BACKUP_TABLES){const schema=source.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table);if(!schema)throw fail("业务表缺失");dest.exec(schema.sql);}
    dest.exec("BEGIN");
    for(const table of BACKUP_TABLES){
      const cols=columns(source,table);const stmt=dest.prepare(`INSERT INTO "${table}" VALUES (${cols.map(()=>"?").join(",")})`);
      for(const original of backupRows(source,table)){
        const row={...original};
        if(table==="assets")row.created_by=null;
        if(table==="projects"&&"data_epoch" in row)row.data_epoch=null;
        stmt.run(...cols.map(c=>row[c]));
      }
    }
    dest.exec(`PRAGMA user_version=${source.prepare("PRAGMA user_version").get().user_version};COMMIT`);
    return dest;
  }catch(error){dest.close();throw error;}
}

export async function exportBackup({dbPath,mediaRoot,directory,scope,reserveBytes=0,progress=()=>{},checkpoint=async()=>{}}){
  await mkdir(directory,{recursive:true,mode:0o700});
  const cleaned=path.join(directory,"cleaned.sqlite");const final=path.join(directory,"db.sqlite");
  let source,db,result,failure;
  try{
    await requireSpace(directory,(await stat(dbPath)).size*4,reserveBytes);
    source=new DatabaseSync(dbPath,{readOnly:true});
    source.exec("PRAGMA busy_timeout=30000");
    // Maintenance has already stopped business writes, so copy only whitelisted business
    // tables directly. A full VACUUM snapshot would temporarily put account tables,
    // password hashes and sessions into the persistent job directory.
    db=businessCopy(source,cleaned);source.close();source=null;
    await checkpoint("business_copied");
    db.exec("PRAGMA foreign_keys=ON");
    const projectIds=scope.type==="projects"?scope.projectIds:null;
    if(scope.type!=="all"&&scope.type!=="projects")throw fail("备份范围无效");
    if(projectIds&&(!Array.isArray(projectIds)||!projectIds.length||projectIds.some(id=>typeof id!=="string"||!db.prepare("SELECT id FROM projects WHERE id=?").get(id))))throw fail("请选择有效的项目");
    if(projectIds){const keep=new Set(projectIds);for(const p of rows(db,"projects"))if(!keep.has(p.id))db.prepare("DELETE FROM projects WHERE id=?").run(p.id);}
    let excludedTrash=0,excludedExamples=0;
    for(const asset of rows(db,"assets")){
      const example=!asset.storage_key&&/^asset-0[1-8]$/.test(asset.id)&&/^https:\/\/picsum\.photos\/seed\/artdatabase-/.test(asset.thumbnail_url??"");
      if(asset.deleted_at||example){if(asset.deleted_at)excludedTrash++;else excludedExamples++;db.prepare("DELETE FROM assets WHERE id=?").run(asset.id);}
    }
    if(projectIds){db.exec("DELETE FROM assets WHERE NOT EXISTS(SELECT 1 FROM project_assets pa WHERE pa.asset_id=assets.id);DELETE FROM tags WHERE NOT EXISTS(SELECT 1 FROM asset_tags at WHERE at.tag_id=tags.id)");}
    db.exec("UPDATE assets SET transcode_status='failed',transcode_progress=0 WHERE transcode_status='processing'");
    if(db.prepare("PRAGMA foreign_key_check").all().length)throw fail("备份引用不完整");
    const files=[],filePaths=new Set();let processedBytes=0;
    for(const asset of rows(db,"assets")){
      if(!KEY.test(asset.storage_key??""))throw fail("正式素材缺少本地媒体："+asset.name);
      for(const [variant,key] of [["blobs",asset.storage_key],["thumbs",asset.thumbnail_key]]){
        if(!key){if(variant==="thumbs"&&!requiresThumbnail(asset))continue;throw fail("素材缩略图缺失："+asset.name);}
        if(!KEY.test(key))throw fail("非法素材存储键");
        const file=path.join(mediaRoot,variant,key);
        let info;try{info=await hashFile(file,n=>{processedBytes+=n;progress({processedBytes});});}catch{throw fail("素材文件缺失或不可读："+asset.name);}
        if(variant==="blobs"){
          if(asset.sha256&&asset.sha256!==info.sha256)throw fail("素材哈希不匹配，请先执行校验哈希："+asset.name);
          if(asset.file_size&&asset.file_size!==info.size)throw fail("素材大小不匹配："+asset.name);
          db.prepare("UPDATE assets SET sha256=?,file_size=?,transcoded_sha256=CASE WHEN transcode_status='ready' THEN ? ELSE transcoded_sha256 END WHERE id=?").run(info.sha256,info.size,info.sha256,asset.id);
        }
        const entry={path:`media/${variant}/${key}`,...info};if(!filePaths.has(entry.path)){files.push(entry);filePaths.add(entry.path);}
      }
    }
    const counts=Object.fromEntries(BACKUP_TABLES.map(t=>[t,db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n]));
    const projects=rows(db,"projects").map(p=>({...p,projectId:p.id,originProjectId:p.origin_project_id??p.id,...projectSummary(db,p)}));
    const schemaVersion=db.prepare("PRAGMA user_version").get().user_version;
    db.exec(`VACUUM INTO '${final.replaceAll("'","''")}'`);db.close();db=null;
    files.unshift({path:"db.sqlite",...await hashFile(final)});
    const manifest={format:BACKUP_FORMAT,formatVersion:BACKUP_FORMAT_VERSION,schemaVersion,createdAt:new Date().toISOString(),source:{appVersion:"0.1.0"},scope:{...scope,includeTrash:false},projects,counts,files,warnings:{excludedTrash,excludedExamples}};
    const manifestJson=JSON.stringify(manifest);
    if(Buffer.byteLength(manifestJson)>16*1024**2||files.length+1>1000000)throw fail("文件清单超出当前校验器安全容量，未发布不完整备份","BACKUP_RESOURCE_LIMIT");
    const manifestFile=path.join(directory,"manifest.json");await writeFile(manifestFile,manifestJson,{mode:0o600});
    await requireSpace(directory,files.reduce((n,f)=>n+f.size,0)+16*1024**2,reserveBytes);
    const archive=path.join(directory,"backup.zip");
    await writeArchive(archive,[{path:"manifest.json",file:manifestFile},...files.map(f=>({path:f.path,file:f.path==="db.sqlite"?final:path.join(mediaRoot,...f.path.split("/").slice(1))}))]);
    result={manifest,archive};
  }catch(error){failure=error;}
  let cleanupError=null;
  try{source?.close();}catch(error){cleanupError??=error;}
  try{db?.close();}catch(error){cleanupError??=error;}
  try{await unlink(cleaned);}catch(error){if(error.code!=="ENOENT")cleanupError??=error;}
  if(cleanupError){
    console.error("[artdatabase] 导出临时文件清理失败:",cleanupError);
    if(!failure)result.cleanupError=cleanupError.message;
  }
  if(failure)throw failure;
  return result;
}
