import { useEffect, useState, useSyncExternalStore } from "react";
import { apiFetch } from "./api";
import { getMaintenance, setMaintenance, subscribeMaintenance } from "./maintenanceState.js";
import { BACKUP_DEFAULTS, type MaintenanceStatus } from "../shared/backup-contracts.js";

export function useMaintenance() {
  const status = useSyncExternalStore(subscribeMaintenance, getMaintenance);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let sequence = 0;
    const check = async () => {
      const request = ++sequence;
      const before = getMaintenance();
      clearTimeout(timer);
      try {
        const data = await apiFetch<{ maintenance: MaintenanceStatus }>("/api/maintenance");
        if (!stopped && request === sequence) {
          if (getMaintenance() === before || data.maintenance.active) setMaintenance(data.maintenance);
          setUnavailable(false);
        }
      } catch { if (!stopped && request === sequence) setUnavailable(true); }
      finally {
        if (!stopped && request === sequence) timer = setTimeout(check, document.hidden ? BACKUP_DEFAULTS.backgroundPollMs : BACKUP_DEFAULTS.pollMs);
      }
    };
    const refresh = () => { void check(); };
    refresh();
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true; clearTimeout(timer);
      window.removeEventListener("online", refresh); window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return { ...status, unavailable };
}
