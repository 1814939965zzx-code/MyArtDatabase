import { BACKUP_CODES } from "../shared/backup-contracts.js";

/** Per-runtime admission gate. No media lock is held while waiting for writes. */
export function createMaintenance(readEpoch) {
  let current = null;
  let inFlight = 0;
  const waiters = new Set();
  return {
    snapshot(admin = false) {
      return { active: Boolean(current), phase: current?.phase ?? "idle", since: current?.since ?? null,
        ...(readEpoch ? {dataEpoch: readEpoch()} : {}),
        ...(admin && current ? { jobId: current.jobId } : {}) };
    },
    begin(jobId, phase = "waiting_for_quiescence") {
      if (current) throw Object.assign(new Error("已有维护任务正在运行"), { code: BACKUP_CODES.busy });
      current = { jobId, phase, since: new Date().toISOString() };
    },
    stage(jobId, phase) {
      if (current?.jobId !== jobId) throw new Error("维护任务身份不匹配");
      current.phase = phase;
    },
    finish(jobId) {
      if (current?.jobId !== jobId) throw new Error("维护任务身份不匹配");
      current = null;
    },
    admit() {
      if (current) return null;
      inFlight += 1;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        inFlight -= 1;
        if (!inFlight) { for (const resolve of waiters) resolve(); waiters.clear(); }
      };
    },
    waitForIdle() {
      return inFlight === 0 ? Promise.resolve() : new Promise((resolve) => waiters.add(resolve));
    },
    response() {
      return Response.json({ error: "素材库正在维护，请等待任务完成", code: BACKUP_CODES.maintenance,
        maintenance: this.snapshot() }, { status: 503, headers: { "Retry-After": "2", "Cache-Control": "no-store" } });
    },
  };
}
