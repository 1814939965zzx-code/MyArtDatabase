/** Browser-only coordination shared with the non-React outbox. No draft data is removed. */
/** @type {import('../shared/backup-contracts.js').MaintenanceStatus & {known: boolean}} */
let snapshot = { active: false, phase: "idle", since: null, known: false };
const listeners = new Set();
export const getMaintenance = () => snapshot;
/** @param {() => void} listener */
export function subscribeMaintenance(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** @param {import('../shared/backup-contracts.js').MaintenanceStatus} next */
export function setMaintenance(next) {
  const epoch = next.dataEpoch ?? snapshot.dataEpoch;
  const stale = snapshot.stale || Boolean(snapshot.dataEpoch && epoch && snapshot.dataEpoch !== epoch);
  const changed = snapshot.active !== next.active || snapshot.phase !== next.phase || snapshot.jobId !== next.jobId || snapshot.dataEpoch !== epoch || !snapshot.known;
  snapshot = { ...next, dataEpoch: epoch, stale, known: true };
  if (changed) for (const listener of listeners) listener();
}
/** @param {string} url */
export function maintenanceAllows(url) {
  const pathname = url.split("?")[0];
  return ["/api/maintenance", "/api/auth/status", "/api/auth/login", "/api/auth/logout"].includes(pathname)
    || pathname === "/api/admin/backups" || pathname.startsWith("/api/admin/backups/");
}
