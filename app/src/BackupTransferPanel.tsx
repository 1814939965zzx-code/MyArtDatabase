import { useEffect, useRef, useState } from "react";
import { apiFetch, observeMaintenance } from "./api";
import { getMaintenance, setMaintenance } from "./maintenanceState.js";
import type { BackupJob, MaintenanceStatus } from "../shared/backup-contracts.js";
import { InlineMessage } from "./ui";
import { BackupFilePicker, ExportBackupForm, type BackupProject, type BackupTab } from "./components/backup/BackupForms";
import { ImportReview, type ImportDecision, type ImportPreview } from "./components/backup/ImportReview";
import { BackupJobCard } from "./components/backup/BackupTask";

const key = () => `backup_${Date.now()}_${Math.random().toString(36).slice(2)}`;

export function BackupTransferPanel({ jobs, tab, onRefresh, onExportStarted }: {
  jobs: BackupJob[]; tab: BackupTab; onRefresh: () => Promise<void>; onExportStarted: () => void;
}) {
  const [projects, setProjects] = useState<BackupProject[]>([]);
  const [scope, setScope] = useState<"all" | "projects">("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [fileName, setFileName] = useState(""), [jobId, setJobId] = useState("");
  const anchor = useRef<string | null>(null), xhr = useRef<XMLHttpRequest | null>(null);
  useEffect(() => {
    let alive = true;
    void apiFetch<{ projects: BackupProject[] }>("/api/projects?includeArchived=1")
      .then(data => { if (alive) setProjects(data.projects); })
      .catch(reason => { if (alive) setError(reason.message); });
    return () => { alive = false; xhr.current?.abort(); };
  }, []);
  const refresh = async () => {
    await onRefresh();
    const data = await apiFetch<{ maintenance: MaintenanceStatus }>("/api/maintenance");
    setMaintenance(data.maintenance);
  };
  const importing = jobs.find(job => job.id === jobId) ?? jobs.find(job => job.kind === "import" && job.state === "awaiting_confirmation");
  const validating = importing && ["receiving", "validating"].includes(importing.state);
  function selectProject(id: string, checked: boolean, range: boolean) {
    let ids = [id];
    if (range && anchor.current) {
      const a = projects.findIndex(project => project.id === anchor.current), b = projects.findIndex(project => project.id === id);
      if (a >= 0 && b >= 0) ids = projects.slice(Math.min(a, b), Math.max(a, b) + 1).map(project => project.id);
    }
    anchor.current = id;
    setSelected(previous => checked ? [...new Set([...previous, ...ids])] : previous.filter(item => !ids.includes(item)));
  }
  async function runExport() {
    setBusy(true); setError("");
    try {
      await apiFetch("/api/admin/backups/export", { method: "POST", headers: { "Idempotency-Key": key() }, body: JSON.stringify(scope === "all" ? { type: "all" } : { type: "projects", projectIds: selected }) });
      onExportStarted(); await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "创建备份失败"); }
    finally { setBusy(false); }
  }
  async function upload(file: File) {
    setBusy(true); setError(""); setUploadProgress(0); setFileName(file.name);
    try {
      const result = await new Promise<{ jobId: string }>((resolve, reject) => {
        const request = new XMLHttpRequest(); xhr.current = request;
        request.open("POST", "/api/admin/backups/import");
        request.setRequestHeader("Content-Type", "application/zip"); request.setRequestHeader("Idempotency-Key", key());
        request.upload.onprogress = event => { if (event.lengthComputable) setUploadProgress(Math.round(event.loaded / event.total * 100)); };
        request.onload = () => {
          let data;
          try { data = JSON.parse(request.responseText); } catch { reject(new Error("服务器响应无效")); return; }
          void observeMaintenance(new Response(request.responseText, { status: request.status, headers: { "Content-Type": "application/json" } }));
          if (request.status >= 200 && request.status < 300) resolve(data); else reject(new Error(data.error || "上传失败"));
        };
        request.onerror = () => reject(new Error("上传中断，请重新选择备份文件"));
        request.onabort = () => reject(new Error("上传已取消")); request.send(file);
      });
      setJobId(result.jobId); await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "上传失败"); }
    finally { setBusy(false); setUploadProgress(null); xhr.current = null; }
  }
  return <>
    <div hidden={tab !== "export"}><ExportBackupForm projects={projects} scope={scope} selected={selected} busy={busy} onScope={setScope} onSelect={selectProject} onSubmit={() => void runExport()} /></div>
    <div hidden={tab !== "import"}><div className="flex flex-col gap-5">
      <BackupFilePicker busy={busy || Boolean(validating)} progress={uploadProgress} fileName={fileName} onFile={file => void upload(file)} />
      {importing?.state === "awaiting_confirmation" ? <ImportDecisions key={`${importing.id}:${importing.report?.version}`} job={importing} onRefresh={refresh} /> : importing ? <BackupJobCard job={importing} /> : null}
    </div></div>
    {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
  </>;
}

function ImportDecisions({ job, onRefresh }: { job: BackupJob; onRefresh: () => Promise<void> }) {
  const report = job.report!;
  const [choices, setChoices] = useState<ImportDecision[]>(() => report.projects.map(project => ({ id: project.id, action: project.defaultAction, targetId: project.candidates.length === 1 ? project.candidates[0].id : "" })));
  const [orphans, setOrphans] = useState(false), [unusedTags, setUnusedTags] = useState(false);
  const [confirmed, setConfirmed] = useState(false), [preview, setPreview] = useState<ImportPreview | null>(null);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const serialized = JSON.stringify({ reportVersion: report.version, projects: choices, includeOrphans: orphans, includeUnusedTags: unusedTags });
  const ready = choices.length === report.projects.length && choices.every(choice => choice.action !== "overwrite" || Boolean(choice.targetId));
  useEffect(() => {
    if (!ready) return;
    let live = true;
    const timer = setTimeout(() => {
      void apiFetch<ImportPreview>(`/api/admin/backups/import/${job.id}/preview`, { method: "POST", body: serialized })
        .then(value => { if (live) { setPreview(value); setError(""); } })
        .catch(reason => { if (live) setError(reason.message); });
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [serialized, ready, job.id]);
  function invalidate() { setPreview(null); setConfirmed(false); setError(""); }
  async function execute() {
    setBusy(true); setError("");
    try { await apiFetch(`/api/admin/backups/import/${job.id}/apply`, { method: "POST", body: serialized }); await onRefresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "导入失败"); }
    finally { setBusy(false); }
  }
  async function recheck() {
    setBusy(true); setError("");
    try { await apiFetch(`/api/admin/backups/import/${job.id}/recheck`, { method: "POST" }); await onRefresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "重新对比失败"); }
    finally { setBusy(false); }
  }
  return <ImportReview job={job} choices={choices} orphans={orphans} unusedTags={unusedTags} confirmed={confirmed} preview={preview} busy={busy} error={error} disabled={getMaintenance().active}
    onChoice={(id, update) => { invalidate(); setChoices(previous => previous.map(choice => choice.id === id ? { ...choice, ...update } : choice)); }}
    onOrphans={value => { invalidate(); setOrphans(value); }} onUnusedTags={value => { invalidate(); setUnusedTags(value); }} onConfirmed={setConfirmed}
    onExecute={() => void execute()} onRecheck={() => void recheck()} />;
}
