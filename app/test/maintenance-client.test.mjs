import test from "node:test";
import assert from "node:assert/strict";
import { setMaintenance, getMaintenance } from "../src/maintenanceState.js";

const saved = new Map();
globalThis.window = {
  setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {},
  localStorage: {getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)},
};
const { createOutbox } = await import("../src/sync/outbox.ts");
const { apiRequest, cancelPendingMaintenanceWrites } = await import("../src/api.ts");
const active = () => setMaintenance({active:true,phase:"checking_storage",since:new Date().toISOString()});
const idle = () => setMaintenance({active:false,phase:"idle",since:null});
const tick = () => new Promise(resolve=>setImmediate(resolve));

test("维护暂停保留草稿，结束后同一队列继续提交，不需卸载组件", async () => {
  const batches=[];
  const box=createOutbox({storageKey:"maintenance-draft",submit:async batch=>{batches.push(batch);return {};}});
  try {
    active(); box.set("a",{x:7}); await box.flush();
    assert.equal(batches.length,0); assert.equal(box.pendingCount(),1);
    assert.match(saved.get("maintenance-draft"),/"x":7/);
    idle(); await box.flush();
    assert.equal(batches.length,1); assert.equal(batches[0][0].payload.x,7);
    assert.equal(box.pendingCount(),0); assert.equal(saved.has("maintenance-draft"),false);
  } finally {box.dispose();idle();}
});

test("维护开始时已经在传的同步结果仍会确认，未发送的下一批等待维护结束", async () => {
  let release;
  const response=new Promise(resolve=>{release=resolve;});
  let submitted=0;
  const box=createOutbox({storageKey:"in-flight",maxBatch:1,submit:async()=>{submitted++;if(submitted===1)await response;return {};}});
  try {
    idle();box.set("a",{x:1});box.set("b",{x:2});const writing=box.flush();
    active();release();await writing;
    assert.equal(submitted,1);assert.equal(box.pendingCount(),1);
    idle();await box.flush();assert.equal(submitted,2);assert.equal(box.pendingCount(),0);
  }finally{box.dispose();idle();}
});

test("自动保存等待维护结束；只有服务端明确拒绝准入的503可重试，普通503不重放", async () => {
  const original=globalThis.fetch;let calls=0;
  try {
    active();globalThis.fetch=async()=>{calls++;return Response.json({ok:true});};
    const pending=apiRequest("/api/assets",{method:"PATCH",body:'{"id":"a"}'});
    await tick();assert.equal(calls,0);idle();assert.equal((await pending).status,200);assert.equal(calls,1);
    calls=0;globalThis.fetch=async()=>{calls++;return calls===1?Response.json({code:"MAINTENANCE",maintenance:{active:true,phase:"checking_storage",since:null}},{status:503}):Response.json({ok:true});};
    const rejected=apiRequest("/api/assets",{method:"PATCH",body:"{}"});await tick();assert.equal(calls,1);
    idle();assert.equal((await rejected).status,200);assert.equal(calls,2);
    calls=0;globalThis.fetch=async()=>{calls++;return new Response("proxy unavailable",{status:503});};
    assert.equal((await apiRequest("/api/assets",{method:"PATCH",body:"{}"})).status,503);assert.equal(calls,1);
  }finally{globalThis.fetch=original;idle();}
});

test("维护中的请求可以中止，不会在恢复后偷偷发出", async () => {
  const original=globalThis.fetch;let called=false;
  try{
    active();globalThis.fetch=async()=>{called=true;return Response.json({});};
    const abort=new AbortController();const request=apiRequest("/api/assets",{method:"PATCH",body:"{}",signal:abort.signal});
    abort.abort();await assert.rejects(request,{name:"AbortError"});idle();await tick();assert.equal(called,false);
  }finally{globalThis.fetch=original;idle();}
});

test("维护期间退出登录会取消待续传保存，不在新会话下重放", async () => {
  const original=globalThis.fetch;let calls=0;
  try {
    active();globalThis.fetch=async()=>{calls++;return Response.json({});};
    const saving=apiRequest("/api/assets",{method:"PATCH",body:"{}"});
    await tick();cancelPendingMaintenanceWrites();await assert.rejects(saving,{name:"AbortError"});
    idle();await tick();assert.equal(calls,0);
  }finally{globalThis.fetch=original;idle();}
});

test("导入切换数据代次后，旧等待请求及旧队列不提交，草稿留在原代次键",async()=>{
  const original=globalThis.fetch;let calls=0;
  setMaintenance({active:true,phase:"applying",since:null,dataEpoch:"before-import"});
  const box=createOutbox({storageKey:"old-epoch",submit:async()=>{calls++;return {};}});
  try{
    box.set("a",{x:99});await box.flush();
    globalThis.fetch=async()=>{calls++;return Response.json({});};
    const pending=apiRequest("/api/assets",{method:"PATCH",body:"{}"});
    const rejected=assert.rejects(pending,e=>e.code==="DATA_EPOCH_MISMATCH");
    setMaintenance({active:false,phase:"idle",since:null,dataEpoch:"after-import"});
    await rejected;await box.flush();assert.equal(calls,0);
    assert.match(saved.get("old-epoch:epoch:before-import"),/99/);
    assert.equal(saved.has("old-epoch:epoch:after-import"),false);
    assert.equal(getMaintenance().stale,true);
    await assert.rejects(apiRequest("/api/assets",{method:"PATCH",body:"{}"}),e=>e.code==="DATA_EPOCH_MISMATCH");
  }finally{box.dispose();globalThis.fetch=original;}
});
