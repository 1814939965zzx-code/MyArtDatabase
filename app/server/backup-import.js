import { DatabaseSync } from "node:sqlite";
import { open, readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { openDatabase } from "./db.js";
import { BACKUP_TABLES, BACKUP_FORMAT, BACKUP_FORMAT_VERSION } from "../shared/backup-contracts.js";
import { extractArchive, hashFile, fail, KEY, freeBytes } from "./backup-archive.js";
import { columns, rows, insertRow, projectSummary, requiresThumbnail, backupRows } from "./backup-export.js";
import { changeDataEpoch } from "./data-epoch.js";
import { DATABASE_SCHEMA_VERSION, LEGACY_SCHEMA_VERSION } from "./db-migrations.js";

export function fingerprint(db){
  const hash=createHash("sha256");
  for(const table of BACKUP_TABLES){hash.update(table);for(const row of backupRows(db,table))hash.update(JSON.stringify(row));}
  return hash.digest("hex");
}
async function mediaHeader(file,mime){
  const fd=await open(file,"r");const b=Buffer.alloc(4096);let n;try{n=(await fd.read(b,0,b.length,0)).bytesRead;}finally{await fd.close();}
  const h=b.subarray(0,n),s=h.toString("latin1");
  const image=(mime==="image/jpeg"&&h[0]===255&&h[1]===216)||(mime==="image/png"&&h.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
    ||(mime==="image/gif"&&/^GIF8[79]a/.test(s))||(mime==="image/webp"&&s.startsWith("RIFF")&&s.slice(8,12)==="WEBP")
    ||(["image/tiff","image/x-tiff"].includes(mime)&&(/^(II\*\x00|MM\x00\*)/.test(s)))
    ||(mime==="image/svg+xml"&&/<svg[\s>]/i.test(h.toString("utf8")))
    ||(["image/avif","image/heic","image/heif"].includes(mime)&&s.slice(4,8)==="ftyp"&&/(avif|avis|heic|heix|hevc|hevx|mif1|msf1)/.test(s.slice(8,80)));
  const video=(["video/mp4","video/quicktime","video/3gpp","video/3gpp2"].includes(mime)&&s.slice(4,8)==="ftyp"&&!/(avif|avis|heic|heix)/.test(s.slice(8,40)))
    ||(["video/webm","video/x-matroska"].includes(mime)&&h.subarray(0,4).equals(Buffer.from([26,69,223,163])))
    ||(mime==="video/x-msvideo"&&s.startsWith("RIFF")&&s.slice(8,12)==="AVI ")||(mime==="video/mpeg"&&h[0]===0&&h[1]===0&&h[2]===1);
  if(!image&&!video)throw fail("媒体格式与记录不一致");
}

export async function validateBackup({archive,directory,reserveBytes=0,progress=()=>{}}){
  const extracted=path.join(directory,"extracted");const maxBytes=Math.max(0,(await freeBytes(directory))-reserveBytes);
  let processedBytes=0;
  const entries=await extractArchive(archive,extracted,{maxBytes,reserveBytes,onBytes:n=>{processedBytes+=n;progress({processedBytes});}});
  const entrySet=new Set(entries);
  if(!entries.includes("manifest.json")||!entries.includes("db.sqlite"))throw fail("缺少清单或数据库");
  const manifest=JSON.parse(await readFile(path.join(extracted,"manifest.json"),"utf8"));
  if(manifest.format!==BACKUP_FORMAT||manifest.formatVersion!==BACKUP_FORMAT_VERSION||![LEGACY_SCHEMA_VERSION,DATABASE_SCHEMA_VERSION].includes(manifest.schemaVersion)||!Array.isArray(manifest.files))throw fail("不支持的备份格式或数据库版本，请使用兼容版本的程序");
  const declared=new Map();
  for(const f of manifest.files){
    if(typeof f.path!=="string"||!entrySet.has(f.path.toLowerCase())||declared.has(f.path.toLowerCase())||f.path==="manifest.json"
      ||!Number.isSafeInteger(f.size)||f.size<0||!/^[a-f0-9]{64}$/.test(f.sha256))throw fail("文件清单无效或重复");
    declared.set(f.path.toLowerCase(),f);
    const actual=await hashFile(path.join(extracted,...f.path.split("/")));
    if(actual.sha256!==f.sha256||actual.size!==f.size)throw fail("文件校验失败："+f.path);
  }
  if(declared.size!==entries.length-1)throw fail("存在未声明的压缩包条目");
  const db=new DatabaseSync(path.join(extracted,"db.sqlite"),{readOnly:true});
  const trusted=openDatabase(":memory:");
  try{
    db.exec("PRAGMA trusted_schema=OFF");
    for(const object of db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all()){
      if(!BACKUP_TABLES.includes(object.tbl_name)||!["table","index"].includes(object.type)||(object.type==="table"&&!/^CREATE TABLE\b/i.test(object.sql??"")))throw fail("数据库包含不允许的结构");
    }
    for(const table of BACKUP_TABLES){
      const expected=columns(trusted,table),actual=columns(db,table);
      if(!actual.length||actual.some(c=>!expected.includes(c)))throw fail("数据库表或字段不兼容："+table);
    }
    if(db.prepare("PRAGMA user_version").get().user_version!==manifest.schemaVersion||db.prepare("PRAGMA integrity_check(1)").get().integrity_check!=="ok"||db.prepare("PRAGMA foreign_key_check").all().length)throw fail("数据库损坏、版本与清单不一致或引用不完整");
    const used=new Set(["db.sqlite"]);
    for(const asset of rows(db,"assets")){
      if(asset.deleted_at||!KEY.test(asset.storage_key??""))throw fail("包内包含回收站或非本地正式素材");
      for(const [variant,key] of [["blobs",asset.storage_key],["thumbs",asset.thumbnail_key]]){
        if(!key){if(variant==="thumbs"&&!requiresThumbnail(asset))continue;throw fail("缩略图记录缺失");}
        if(!KEY.test(key))throw fail("非法媒体键");
        const name=`media/${variant}/${key}`;const f=declared.get(name.toLowerCase());if(!f)throw fail("媒体文件缺失");used.add(name.toLowerCase());
        if(variant==="blobs"&&(f.sha256!==asset.sha256||f.size!==asset.file_size||(asset.transcode_status==="ready"&&f.sha256!==asset.transcoded_sha256)))throw fail("素材哈希或大小与清单不一致");
        await mediaHeader(path.join(extracted,...name.split("/")),variant==="thumbs"?"image/webp":asset.mime_type);
      }
    }
    if(used.size!==declared.size)throw fail("清单包含无引用媒体");
    const counts=Object.fromEntries(BACKUP_TABLES.map(t=>[t,db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n]));
    if(!manifest.counts||Object.entries(counts).some(([t,n])=>manifest.counts[t]!==n))throw fail("数据条数不匹配");
    // Copy values into trusted schemas to verify real constraints, never execute input DDL.
    trusted.exec("PRAGMA foreign_keys=OFF;BEGIN");
    for(const table of BACKUP_TABLES){
      for(const original of backupRows(db,table)){
        const row={...original};if(table==="assets"){row.created_by=null;row.thumbnail_url=null;}
        if(table==="projects")row.data_epoch=null;
        insertRow(trusted,table,row);
      }
    }
    trusted.exec("COMMIT;PRAGMA foreign_keys=ON");
    if(trusted.prepare("PRAGMA foreign_key_check").all().length)throw fail("数据不符合当前引用约束");
    if(trusted.prepare("SELECT 1 FROM asset_dimension_values v JOIN project_dimensions d ON d.id=v.dimension_id WHERE d.project_id<>v.project_id").get())throw fail("旧维度值不属于对应项目素材");
    const droppedLegacyDimensionValues=trusted.prepare("SELECT COUNT(*) AS n FROM asset_dimension_values v WHERE NOT EXISTS(SELECT 1 FROM project_assets pa WHERE pa.project_id=v.project_id AND pa.asset_id=v.asset_id)").get().n;
    if(droppedLegacyDimensionValues){
      trusted.prepare("DELETE FROM asset_dimension_values WHERE NOT EXISTS(SELECT 1 FROM project_assets pa WHERE pa.project_id=asset_dimension_values.project_id AND pa.asset_id=asset_dimension_values.asset_id)").run();
      counts.asset_dimension_values-=droppedLegacyDimensionValues;
    }
    for(const p of rows(trusted,"preview_pages")){
      const axes=JSON.parse(p.selected_axes);if(!Array.isArray(axes)||axes.length>3||new Set(axes).size!==axes.length||axes.some(id=>!trusted.prepare("SELECT 1 FROM preview_dimensions WHERE id=? AND page_id=?").get(id,p.id)))throw fail("Page 维度选择无效");
    }
    if(trusted.prepare("SELECT 1 FROM asset_tags GROUP BY asset_id HAVING COUNT(*)>50").get())throw fail("素材标签超过50个");
    if(trusted.prepare("SELECT 1 FROM preview_page_assets WHERE like_rating NOT BETWEEN 0 AND 5 OR pinned NOT IN(0,1) OR liked NOT IN(0,1)").get())throw fail("评分或标记无效");
    let detachedFrameItems=0;
    for(const canvas of rows(trusted,"canvases")){
      const frames=JSON.parse(canvas.frames||"[]");if(!Array.isArray(frames))throw fail("Frame 格式无效");
      const ids=new Set();for(const f of frames){if(typeof f.id!=="string"||ids.has(f.id)||![f.x,f.y,f.width,f.height].every(Number.isFinite)||f.width<0||f.height<0)throw fail("Frame 数据无效");ids.add(f.id);}
      for(const item of trusted.prepare("SELECT * FROM canvas_items WHERE canvas_id=?").all(canvas.id)){
        if(!["image","text","shape"].includes(item.type)||![item.x,item.y,item.width,item.height,item.rotation,item.z_index].every(Number.isFinite)||item.width<0||item.height<0)throw fail("画板元素无效");
        // Frame lists are replaced independently by the existing API. Historical
        // items can retain a removed Frame id; geometry is already absolute.
        // Keep the item and its coordinates, detach only the nonexistent parent.
        if(item.parent_frame_id&&!ids.has(item.parent_frame_id)){
          trusted.prepare("UPDATE canvas_items SET parent_frame_id=NULL WHERE id=?").run(item.id);detachedFrameItems++;
        }
        if(item.type==="image"&&!trusted.prepare("SELECT 1 FROM project_assets WHERE project_id=? AND asset_id=?").get(canvas.project_id,item.asset_id))throw fail("画板素材不属于项目");
        if(item.payload)JSON.parse(item.payload);
      }
    }
    const validated=path.join(directory,"validated.sqlite");
    // Canonical business-only file, no accounts/settings/runtime state even in the staging area.
    const out=new DatabaseSync(validated);try{
      out.exec("PRAGMA foreign_keys=OFF");
      for(const table of BACKUP_TABLES)out.exec(trusted.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table).sql);
      out.exec("BEGIN");for(const table of BACKUP_TABLES)for(const row of backupRows(trusted,table))insertRow(out,table,row);
      out.exec(`PRAGMA user_version=${DATABASE_SCHEMA_VERSION};COMMIT`);
    }finally{out.close();}
    return {counts,warnings:{...manifest.warnings,detachedFrameItems,droppedLegacyDimensionValues},createdAt:manifest.createdAt,scope:manifest.scope,sourceSchemaVersion:manifest.schemaVersion,schemaVersion:DATABASE_SCHEMA_VERSION,validated,manifestHash:(await hashFile(path.join(extracted,"manifest.json"))).sha256};
  }finally{db.close();trusted.close();}
}

export function buildReport(db,validated){
  const source=new DatabaseSync(validated,{readOnly:true});try{
    const targets=rows(db,"projects");
    const projects=rows(source,"projects").map(p=>{
      const exact=targets.filter(t=>t.id===p.id);
      const candidates=exact.length?exact:targets.filter(t=>(t.origin_project_id??t.id)===(p.origin_project_id??p.id)||t.name.trim().toLowerCase()===p.name.trim().toLowerCase());
      return {id:p.id,name:p.name,description:p.description,updatedAt:p.updated_at,archivedAt:p.archived_at,...projectSummary(source,p),
        candidates:candidates.map(t=>({id:t.id,name:t.name,description:t.description,updatedAt:t.updated_at,archivedAt:t.archived_at,...projectSummary(db,t),match:t.id===p.id?"id":(t.origin_project_id??t.id)===(p.origin_project_id??p.id)?"origin":"name"})),defaultAction:exact.length||candidates.some(t=>(t.origin_project_id??t.id)===(p.origin_project_id??p.id))?"skip":"copy"};
    });
    const assets=rows(source,"assets");let duplicateCount=0,trashedDuplicates=0;
    for(const a of assets){const found=db.prepare("SELECT deleted_at FROM assets WHERE sha256=? ORDER BY deleted_at IS NOT NULL,created_at LIMIT 1").get(a.sha256);if(found){duplicateCount++;if(found.deleted_at)trashedDuplicates++;}}
    const orphanCount=source.prepare("SELECT COUNT(*) AS n FROM assets a WHERE NOT EXISTS(SELECT 1 FROM project_assets pa WHERE pa.asset_id=a.id)").get().n;
    return {version:randomUUID(),targetFingerprint:fingerprint(db),projects,assetCount:assets.length,duplicateCount,trashedDuplicates,orphanCount,
      unusedTagCount:source.prepare("SELECT COUNT(*) AS n FROM tags t WHERE NOT EXISTS(SELECT 1 FROM asset_tags a WHERE a.tag_id=t.id)").get().n};
  }finally{source.close();}
}

export function importPlan(source,report,decisions){
  if(decisions.reportVersion!==report.version||!Array.isArray(decisions.projects)||decisions.projects.length!==report.projects.length)throw fail("导入报告已过期或选择不完整","IMPORT_REPORT_STALE");
  const seen=new Set(),targetIds=new Set();
  const selected=[];
  for(const d of decisions.projects){
    const p=report.projects.find(p=>p.id===d.id);if(!p||seen.has(d.id)||!["copy","overwrite","skip"].includes(d.action))throw fail("项目选择无效");seen.add(d.id);
    if(d.action==="overwrite"){
      if(!p.candidates.some(c=>c.id===d.targetId)||targetIds.has(d.targetId))throw fail("请选择唯一有效覆盖目标");targetIds.add(d.targetId);
    }
    if(d.action!=="skip")selected.push(d);
  }
  const noop=report.projects.length>0&&!selected.length;
  const assets=new Set();for(const p of selected)for(const row of source.prepare("SELECT asset_id FROM project_assets WHERE project_id=?").all(p.id))assets.add(row.asset_id);
  if(!noop&&decisions.includeOrphans===true)for(const a of source.prepare("SELECT id FROM assets a WHERE NOT EXISTS(SELECT 1 FROM project_assets pa WHERE pa.asset_id=a.id)").all())assets.add(a.id);
  return {noop:noop||(!selected.length&&!assets.size&&decisions.includeUnusedTags!==true),selected,assetIds:[...assets],overwriteIds:[...targetIds],includeUnusedTags:!noop&&decisions.includeUnusedTags===true};
}

export function commitImport(db,source,plan,mediaMap,jobId){
  const maps=Object.fromEntries(["projects","assets","tags","preview_pages","preview_dimensions","project_dimensions","canvases","canvas_items","frames"].map(t=>[t,new Map()]));
  const result={newAssets:0,reusedAssets:plan.reusedAssets??0,newProjects:0,overwrittenProjects:0,skippedProjects:source.prepare("SELECT COUNT(*) AS n FROM projects").get().n-plan.selected.length};
  const oldRevision=db.prepare("SELECT revision FROM canvases UNION ALL SELECT revision FROM preview_pages").all().reduce((n,r)=>Math.max(n,r.revision),Date.now())+1;
  db.exec("BEGIN IMMEDIATE");try{
    for(const id of plan.assetIds){const a=source.prepare("SELECT * FROM assets WHERE id=?").get(id);
      const next=randomUUID(),file=mediaMap[id];if(!file)throw fail("媒体准备不完整");maps.assets.set(id,next);
      insertRow(db,"assets",{...a,id:next,created_by:null,storage_key:file.storageKey,thumbnail_key:file.thumbnailKey,thumbnail_url:null});result.newAssets++;
      for(const link of source.prepare("SELECT * FROM asset_tags WHERE asset_id=? ORDER BY position").all(id)){
        const tag=source.prepare("SELECT * FROM tags WHERE id=?").get(link.tag_id);let target=db.prepare("SELECT id FROM tags WHERE name=? COLLATE NOCASE").get(tag.name);
        if(!target){target={id:randomUUID()};insertRow(db,"tags",{...tag,id:target.id});}
        insertRow(db,"asset_tags",{...link,asset_id:next,tag_id:target.id});
      }
    }
    if(plan.includeUnusedTags)for(const tag of source.prepare("SELECT * FROM tags t WHERE NOT EXISTS(SELECT 1 FROM asset_tags a WHERE a.tag_id=t.id)").all())if(!db.prepare("SELECT 1 FROM tags WHERE name=? COLLATE NOCASE").get(tag.name))insertRow(db,"tags",{...tag,id:randomUUID()});
    for(const choice of plan.selected){
      const p=source.prepare("SELECT * FROM projects WHERE id=?").get(choice.id);
      const next=choice.action==="overwrite"?choice.targetId:(!db.prepare("SELECT 1 FROM projects WHERE id=?").get(p.id)?p.id:randomUUID());maps.projects.set(p.id,next);
      if(choice.action==="overwrite"){db.prepare("DELETE FROM projects WHERE id=?").run(next);result.overwrittenProjects++;}else result.newProjects++;
      let name=p.name;if(choice.action==="copy"&&db.prepare("SELECT 1 FROM projects WHERE name=? COLLATE NOCASE").get(name)){
        let n=1;do{name=`${p.name} (导入${n===1?"":" "+n})`;n++;}while(db.prepare("SELECT 1 FROM projects WHERE name=? COLLATE NOCASE").get(name));
      }
      insertRow(db,"projects",{...p,id:next,name,origin_project_id:p.origin_project_id??p.id,data_epoch:randomUUID()});
    }
    const rewrite=(value,canvasId)=>{if(Array.isArray(value))return value.map(v=>rewrite(v,canvasId));if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,["frameId","parentFrameId"].includes(k)?maps.frames.get(canvasId+"|"+v)??v:["assetId","pageId","dimensionId","canvasId"].includes(k)?[...Object.values(maps)].map(m=>m.get(v)).find(Boolean)??v:rewrite(v,canvasId)]));return value;};
    for(const table of ["project_dimensions","project_assets","asset_dimension_values","preview_pages","preview_dimensions","preview_page_assets","preview_dimension_values","canvases","canvas_items"]){
      for(const original of backupRows(source,table)){
        const row={...original};
        let projectId=row.project_id;
        if(table==="preview_dimensions"||table==="preview_dimension_values")projectId=source.prepare("SELECT project_id FROM preview_pages WHERE id=?").get(row.page_id)?.project_id;
        if(table==="canvas_items")projectId=source.prepare("SELECT project_id FROM canvases WHERE id=?").get(row.canvas_id)?.project_id;
        if(!maps.projects.has(projectId))continue;
        if(row.asset_id&&!maps.assets.has(row.asset_id))continue;
        if(row.id){const next=randomUUID();maps[table]?.set(row.id,next);row.id=next;}
        if("project_id"in row)row.project_id=maps.projects.get(projectId);
        if(row.asset_id)row.asset_id=maps.assets.get(row.asset_id);
        if(row.page_id)row.page_id=maps.preview_pages.get(row.page_id);
        if(row.dimension_id)row.dimension_id=maps.preview_dimensions.get(row.dimension_id)??maps.project_dimensions.get(row.dimension_id);
        if(row.canvas_id)row.canvas_id=maps.canvases.get(row.canvas_id);
        if(table==="preview_pages"){row.revision=oldRevision;/* axes patched after dimensions */row.selected_axes="[]";}
        if(table==="canvases"){
          row.revision=oldRevision;row.frames=JSON.stringify(JSON.parse(row.frames||"[]").map(f=>{const id=randomUUID();maps.frames.set(original.id+"|"+f.id,id);return {...f,id};}));
        }
        if(row.parent_frame_id)row.parent_frame_id=maps.frames.get(original.canvas_id+"|"+row.parent_frame_id)??null;
        if(row.payload)row.payload=JSON.stringify(rewrite(JSON.parse(row.payload),original.canvas_id));
        if("last_rev"in row)row.last_rev=oldRevision;
        if(table==="project_assets"){
          db.prepare("INSERT INTO project_assets(project_id,asset_id,favorite,created_at) VALUES(?,?,?,?) ON CONFLICT(project_id,asset_id) DO UPDATE SET favorite=MAX(favorite,excluded.favorite)").run(row.project_id,row.asset_id,row.favorite,row.created_at);
        }else if(table==="preview_page_assets"){
          db.prepare("INSERT INTO preview_page_assets(page_id,project_id,asset_id,pinned,liked,like_rating,like_order) VALUES(?,?,?,?,?,?,?) ON CONFLICT(page_id,asset_id) DO UPDATE SET pinned=MAX(pinned,excluded.pinned),liked=MAX(liked,excluded.liked),like_rating=MAX(like_rating,excluded.like_rating),like_order=MAX(like_order,excluded.like_order)").run(row.page_id,row.project_id,row.asset_id,row.pinned,row.liked,row.like_rating,row.like_order);
        }else if(["asset_dimension_values","preview_dimension_values"].includes(table)){
          const cols=Object.keys(row);db.prepare(`INSERT OR IGNORE INTO "${table}" (${cols.map(c=>`"${c}"`).join(",")}) VALUES (${cols.map(()=>"?").join(",")})`).run(...cols.map(c=>row[c]));
        }else insertRow(db,table,row);
      }
    }
    for(const p of rows(source,"preview_pages"))if(maps.preview_pages.has(p.id))db.prepare("UPDATE preview_pages SET selected_axes=? WHERE id=?").run(JSON.stringify(JSON.parse(p.selected_axes).map(id=>maps.preview_dimensions.get(id))),maps.preview_pages.get(p.id));
    if(db.prepare("PRAGMA foreign_key_check").all().length)throw fail("导入引用校验失败");
    result.dataEpoch=changeDataEpoch(db);
    db.prepare("INSERT INTO backup_commits (job_id,result_json) VALUES (?,?)").run(jobId,JSON.stringify(result));
    db.exec("COMMIT");return result;
  }catch(error){db.exec("ROLLBACK");throw error;}
}
