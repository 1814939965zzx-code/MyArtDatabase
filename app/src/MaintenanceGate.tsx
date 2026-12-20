import { useEffect, useRef, useState } from "react";
import { Archive, Clock3, ShieldCheck, Upload } from "lucide-react";
import { apiFetch } from "./api";
import { getMaintenance, setMaintenance } from "./maintenanceState.js";
import { BACKUP_DEFAULTS, type BackupJob } from "../shared/backup-contracts.js";
import { Button, EmptyState, InlineMessage, Modal, Tabs } from "./ui";
import { BackupTransferPanel } from "./BackupTransferPanel";
import { BackupJobCard, BackupMaintenanceView } from "./components/backup/BackupTask";
import type { BackupTab } from "./components/backup/BackupForms";

export function MaintenanceGate({ admin, since, phase, onLogout }: { admin: boolean; since: string | null; phase: string; onLogout?: () => void }) {
  const gate = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const focus = () => { if (!gate.current?.contains(document.activeElement)) gate.current?.focus(); };
    const key = (event: KeyboardEvent) => {
      // Prevent document-level board shortcuts while leaving login/logout controls usable.
      if (event.key !== "Tab") { event.stopPropagation(); return; }
      const buttons = gate.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
      if (!buttons?.length) { event.preventDefault(); return; }
      const next = event.shiftKey ? buttons[buttons.length - 1] : buttons[0];
      if (document.activeElement === (event.shiftKey ? buttons[0] : buttons[buttons.length - 1]) || document.activeElement === gate.current) {
        event.preventDefault(); next.focus();
      }
      event.stopPropagation();
    };
    focus(); document.addEventListener("focusin", focus); window.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("focusin", focus); window.removeEventListener("keydown", key, true); };
  }, []);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  return <div ref={gate} tabIndex={-1} className="fixed inset-0 z-maintenance grid place-items-center overflow-auto bg-paper p-5" role="dialog" aria-modal="true" aria-label="素材库维护中">
    <BackupMaintenanceView admin={admin} phase={phase} elapsed={since ? Math.max(0, Math.floor((now - Date.parse(since)) / 1000)) : undefined} onLogout={onLogout}>
      {admin ? <MaintenanceJobs readOnly /> : null}
    </BackupMaintenanceView>
  </div>;
}

export function MaintenanceJobs({ readOnly = false }: { readOnly?: boolean }) {
  const [jobs, setJobs] = useState<BackupJob[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState(7);
  const [enabled,setEnabled]=useState(false);
  const [tab, setTab] = useState<BackupTab>("export");
  const [removing, setRemoving] = useState<string | null>(null);
  async function refresh(){
    const data=await apiFetch<{jobs:BackupJob[];config:{retentionDays:number;exportEnabled:boolean}}>("/api/admin/backups");
    setJobs(data.jobs);setDays(data.config.retentionDays);setEnabled(data.config.exportEnabled);
  }
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const data = await apiFetch<{ jobs: BackupJob[]; config: {retentionDays: number;exportEnabled:boolean} }>("/api/admin/backups");
        if (active) { setJobs(data.jobs); setDays(data.config.retentionDays);setEnabled(data.config.exportEnabled); setError(""); }
      } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : "无法获取任务"); }
    };
    void load(); const timer = setInterval(() => { void load(); }, BACKUP_DEFAULTS.pollMs);
    return () => { active = false; clearInterval(timer); };
  }, []);
  async function start() {
    setBusy(true); setError("");
    try {
      await apiFetch("/api/admin/backups/maintenance-check", { method: "POST", headers: { "Idempotency-Key": `check_${Date.now()}_${Math.random().toString(36).slice(2)}` } });
      const data = await apiFetch<{maintenance: import("../shared/backup-contracts.js").MaintenanceStatus}>("/api/maintenance");
      setMaintenance(data.maintenance);
      const result = await apiFetch<{jobs: BackupJob[]}>("/api/admin/backups"); setJobs(result.jobs);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "无法开始准备检查"); }
    finally { setBusy(false); }
  }
  async function remove(id: string) {
    setRemoving(id); setError("");
    try { await apiFetch(`/api/admin/backups/jobs/${id}`, { method: "DELETE" }); await refresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "清理失败"); }
    finally { setRemoving(null); }
  }
  const visibleJobs = readOnly ? jobs.filter(job => job.id === getMaintenance().jobId || !["completed", "failed", "awaiting_confirmation"].includes(job.state)) : jobs;
  return <div className="flex min-w-0 flex-col gap-5">
    {!readOnly ? <Tabs value={tab} onChange={setTab} className="overflow-x-auto [&_button]:whitespace-nowrap [&_button]:px-2" items={[
      { value: "export", label: "导出备份", icon: <Archive size={14} aria-hidden /> },
      { value: "import", label: "导入备份", icon: <Upload size={14} aria-hidden /> },
      { value: "history", label: "任务记录", count: jobs.length, icon: <Clock3 size={14} aria-hidden /> },
    ]} /> : null}
    {!readOnly && enabled ? <BackupTransferPanel jobs={jobs} tab={tab} onRefresh={refresh} onExportStarted={() => setTab("history")} /> : null}
    {!readOnly && tab === "export" ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-4"><div><h3 className="m-0 text-sm font-medium text-ink-label">先检查备份环境</h3><p className="mb-0 mt-1 text-xs text-muted">检查空间与维护协调，也会短暂暂停全站操作。</p></div><Button size="sm" variant="ghost" icon={<ShieldCheck size={14} aria-hidden />} loading={busy} disabled={getMaintenance().active} onClick={() => void start()}>准备检查</Button></div> : null}
    {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
    {readOnly || tab === "history" ? <section className="flex flex-col gap-3" aria-label="备份任务记录">
      {!readOnly ? <div className="flex flex-wrap justify-between gap-2 text-xs text-muted"><span>关闭面板不会中止服务器上的任务。</span><span>记录及文件保留 {days} 天</span></div> : null}
      <div className="flex max-h-96 flex-col gap-3 overflow-y-auto" aria-live="polite">
        {visibleJobs.length ? visibleJobs.map(job => <BackupJobCard key={job.id} job={job} readOnly={readOnly} removing={removing === job.id} onRemove={!readOnly && ["completed", "failed"].includes(job.state) ? () => void remove(job.id) : undefined} />) : !readOnly ? <EmptyState compact icon={<Clock3 size={24} />} title="还没有备份任务" description="导出备份或上传备份后，可以在这里查看结果和下载文件。" /> : null}
      </div>
    </section> : null}
  </div>;
}

export function BackupPreparationModal({ onClose }: {onClose: () => void}) {
  return <Modal open size="xl" eyebrow="DATA BACKUP" title="数据备份与恢复" description="备份项目与素材，或从已有备份中导入。" className="flex max-h-[calc(100dvh-40px)] flex-col" bodyClassName="min-h-0 overflow-y-auto" onClose={onClose}><MaintenanceJobs /></Modal>;
}
