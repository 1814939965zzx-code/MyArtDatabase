import yauzl from "yauzl";
import yazl from "yazl";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, statfs, rename } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { createHash } from "node:crypto";
import path from "node:path";

export const KEY=/^[A-Za-z0-9_-]{1,128}$/;
export const fail=(message,code="BACKUP_INVALID")=>Object.assign(new Error(message),{code,status:400});
export async function hashFile(file,onBytes=()=>{}) {
  const hash=createHash("sha256");let size=0;
  for await (const chunk of createReadStream(file)){hash.update(chunk);size+=chunk.length;onBytes(chunk.length);}
  return {sha256:hash.digest("hex"),size};
}
export async function syncFile(file){const fd=await open(file,"r+");try{await fd.sync();}finally{await fd.close();}}
export async function syncDirectory(dir){
  let fd;try{fd=await open(dir,"r");await fd.sync();}catch(e){if(process.platform!=="win32"||!["EPERM","EACCES","EISDIR","EINVAL"].includes(e.code))throw e;}finally{await fd?.close();}
}
export async function freeBytes(dir){const s=await statfs(dir);return s.bavail*s.bsize;}
export async function requireSpace(dir,bytes,reserve){if((await freeBytes(dir))<bytes+reserve)throw fail("磁盘空间不足，无法完整备份或导入","INSUFFICIENT_DISK_SPACE");}
export async function writeArchive(file,entries){
  const zip=new yazl.ZipFile();const tmp=file+".part";
  const output=createWriteStream(tmp,{flags:"wx",mode:0o600});
  const done=pipeline(zip.outputStream,output);
  zip.on("error",error=>zip.outputStream.destroy(error));
  try{
    for(const entry of entries)zip.addFile(entry.file,entry.path,{compress:entry.path==="db.sqlite",forceZip64Format:true});
    zip.end({forceZip64Format:true});await done;await syncFile(tmp);await rename(tmp,file);await syncDirectory(path.dirname(file));
  }catch(error){zip.outputStream.destroy(error);await done.catch(()=>{});throw error;}
}

/** Lazy, bounded extraction. No directories, aliases, links, encryption or arbitrary paths. */
export async function extractArchive(file,directory,{maxBytes,reserveBytes=0,onBytes=()=>{}}){
  await mkdir(directory,{recursive:true,mode:0o700});
  const zip=await new Promise((resolve,reject)=>yauzl.open(file,{lazyEntries:true,autoClose:true,validateEntrySizes:true,strictFileNames:true},(e,z)=>e?reject(e):resolve(z)));
  const names=new Set();let total=0,count=0;
  return await new Promise((resolve,reject)=>{
    let failed=false;
    const stop=error=>{if(failed)return;failed=true;zip.close();reject(error);};
    zip.on("error",stop);
    zip.on("end",()=>{if(!failed)resolve([...names]);});
    zip.on("entry",entry=>{void(async()=>{
      const name=entry.fileName;
      if(!/^(manifest\.json|db\.sqlite|media\/(blobs|thumbs)\/[A-Za-z0-9_-]{1,128})$/.test(name)
        ||names.has(name.toLowerCase())||++count>1000000||(entry.generalPurposeBitFlag&1)
        ||![0,8].includes(entry.compressionMethod)||((entry.externalFileAttributes>>>16)&0xf000)===0xa000)throw fail("压缩包含非法、重复或不支持的条目");
      names.add(name.toLowerCase());
      if(!Number.isSafeInteger(entry.uncompressedSize)||entry.uncompressedSize<0
        ||entry.uncompressedSize>maxBytes-total
        ||entry.uncompressedSize>Math.max(entry.compressedSize,1)*1000
        ||(name==="manifest.json"&&entry.uncompressedSize>16*1024**2))throw fail("压缩包解压量或压缩比超限");
      await requireSpace(directory,entry.uncompressedSize,reserveBytes);
      const dest=path.join(directory,...name.split("/"));await mkdir(path.dirname(dest),{recursive:true,mode:0o700});
      const input=await new Promise((yes,no)=>zip.openReadStream(entry,(e,s)=>e?no(e):yes(s)));
      let bytes=0;
      const meter=new Transform({transform(chunk,encoding,callback){
        bytes+=chunk.length;total+=chunk.length;
        if(total>maxBytes||bytes>entry.uncompressedSize)callback(fail("实际解压量超限"));
        else{onBytes(chunk.length);callback(null,chunk);}
      }});
      await pipeline(input,meter,createWriteStream(dest,{flags:"wx",mode:0o600}));
      if(bytes!==entry.uncompressedSize)throw fail("压缩包条目大小不符");
      zip.readEntry();
    })().catch(stop);});
    zip.readEntry();
  });
}
