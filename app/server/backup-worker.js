import { parentPort, workerData } from "node:worker_threads";
import { exportBackup } from "./backup-export.js";
import { validateBackup, commitImport } from "./backup-import.js";
import { DatabaseSync } from "node:sqlite";
try{
  let last=0;const progress=update=>{if(Date.now()-last>100){last=Date.now();parentPort.postMessage({progress:update});}};
  let result;
  if(workerData.action==="commit"){
    const {dbPath,validated,plan,mediaMap,jobId}=workerData.options;const db=new DatabaseSync(dbPath),source=new DatabaseSync(validated,{readOnly:true});
    try{db.exec("PRAGMA busy_timeout=30000;PRAGMA foreign_keys=ON;PRAGMA synchronous=FULL");result=commitImport(db,source,plan,mediaMap,jobId);}finally{db.close();source.close();}
  }else result=workerData.action==="export"?await exportBackup({...workerData.options,progress}):await validateBackup({...workerData.options,progress});
  parentPort.postMessage({result});
}catch(error){parentPort.postMessage({error:{message:error.message,code:error.code??"BACKUP_FAILED"}});}
