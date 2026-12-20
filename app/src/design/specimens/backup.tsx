import { useState } from "react";
import type { BackupJob } from "../../../shared/backup-contracts.js";
import { Badge, Button, EmptyState, InlineMessage, Modal, Tabs } from "../../ui";
import { BackupFilePicker, ExportBackupForm } from "../../components/backup/BackupForms";
import { BackupJobCard, BackupMaintenanceView } from "../../components/backup/BackupTask";
import { ImportReview, type ImportDecision } from "../../components/backup/ImportReview";

const projects = [
  { id: "design-backup-a", name: "秋季品牌视觉", assetCount: 86 },
  { id: "design-backup-b", name: "材质与光感", assetCount: 24 },
  { id: "design-backup-c", name: "2025 灵感存档", assetCount: 42, archivedAt: "2025-12-10" },
];
const sample: BackupJob = {
  id: "design-preview-only", kind: "import", state: "awaiting_confirmation", stage: "awaiting_confirmation",
  createdAt: "2026-12-20T09:15:00Z", updatedAt: "2026-12-20T09:16:00Z", processedBytes: 335 * 1024 ** 2,
  summary: { warnings: { detachedFrameItems: 4 } },
  report: {
    version: "design-report", assetCount: 110, duplicateCount: 24, trashedDuplicates: 2, orphanCount: 3, unusedTagCount: 5,
    projects: [{
      id: projects[0].id, name: projects[0].name, description: "品牌摄影、配色与包装参考", updatedAt: "2026-12-19 08:30:00", contentUpdatedAt: "2026-12-19 08:30:00",
      assetCount: 86, pageCount: 3, dimensionCount: 6, canvasCount: 2, pageRevision: 18, defaultAction: "skip",
      candidates: [{ id: "design-target-a", name: "秋季品牌视觉", description: "团队正在整理的视觉方向", updatedAt: "2026-12-20 07:30:00", contentUpdatedAt: "2026-12-20 07:30:00", assetCount: 78, pageCount: 3, dimensionCount: 6, canvasCount: 2, pageRevision: 22, match: "id" }],
    }, {
      id: projects[1].id, name: projects[1].name, description: "金属、织物与自然光", updatedAt: "2026-12-18 06:00:00", contentUpdatedAt: "2026-12-18 06:00:00",
      assetCount: 24, pageCount: 1, dimensionCount: 2, canvasCount: 1, pageRevision: 4, defaultAction: "copy", candidates: [],
    }],
  },
};

type PreviewTab = "export" | "upload" | "review" | "jobs" | "maintenance";

/** Pure production views with local fixtures: no API, gate store or business mutations. */
export function BackupSpecimen() {
  const [tab, setTab] = useState<PreviewTab>("export"), [open, setOpen] = useState(false);
  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><p className="m-0 text-xs text-muted">使用正式界面的同一份展示组件；所有操作仅作用于本地示例。</p><Button size="sm" onClick={() => setOpen(true)}>预览完整弹窗</Button></div>
    <Tabs value={tab} onChange={setTab} items={[
      { value: "export", label: "导出范围" }, { value: "upload", label: "上传状态" }, { value: "review", label: "项目对比" },
      { value: "jobs", label: "任务结果" }, { value: "maintenance", label: "维护页" },
    ]} />
    <div className="max-w-[812px]"><BackupPreview key={tab} view={tab} /></div>
    {open ? <Modal open size="xl" eyebrow="DATA BACKUP" title="数据备份与恢复" description="备份项目与素材，或从已有备份中导入。" className="flex max-h-[calc(100dvh-40px)] flex-col" bodyClassName="min-h-0 overflow-y-auto" onClose={() => setOpen(false)}><InlineMessage>设计预览，不会打包、上传、清理文件或修改现有数据。</InlineMessage><BackupPreview view={tab} /></Modal> : null}
  </div>;
}

function BackupPreview({ view }: { view: PreviewTab }) {
  const [scope, setScope] = useState<"all" | "projects">("all"), [selected, setSelected] = useState<string[]>([projects[0].id]);
  const [progress, setProgress] = useState<number | null>(null), [fileName, setFileName] = useState("");
  const [choices, setChoices] = useState<ImportDecision[]>(sample.report!.projects.map(project => ({ id: project.id, action: project.defaultAction, targetId: project.candidates[0]?.id })));
  const [orphans, setOrphans] = useState(false), [unusedTags, setUnusedTags] = useState(false), [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState(""), [member, setMember] = useState(false), [phase, setPhase] = useState("exporting");
  const included = choices.filter(choice => choice.action !== "skip");
  const count = included.reduce((sum, choice) => sum + (sample.report!.projects.find(project => project.id === choice.id)?.assetCount ?? 0), 0) + (included.length && orphans ? 3 : 0);
  const reused = Math.min(count, 24);
  const reset = () => { setConfirmed(false); setNotice(""); };
  return <div className="flex flex-col gap-4">
    {view === "export" ? <ExportBackupForm projects={projects} scope={scope} selected={selected} busy={false} onScope={setScope}
      onSelect={(id, checked, range) => { const index = projects.findIndex(project => project.id === id); const ids = range ? projects.slice(0, index + 1).map(project => project.id) : [id]; setSelected(previous => checked ? [...new Set([...previous, ...ids])] : previous.filter(value => !ids.includes(value))); }}
      onSubmit={() => setNotice("已预览导出操作；未创建真实任务。 ")} /> : null}
    {view === "upload" ? <><div className="flex flex-wrap gap-2"><Button size="sm" onClick={() => setProgress(42)}>上传中</Button><Button size="sm" onClick={() => setProgress(100)}>等待校验</Button><Button size="sm" variant="ghost" onClick={() => setProgress(null)}>初始状态</Button></div><BackupFilePicker busy={progress !== null} progress={progress} fileName={fileName} onFile={file => { setFileName(file.name); setProgress(42); }} /></> : null}
    {view === "review" ? <ImportReview job={sample} choices={choices} orphans={orphans} unusedTags={unusedTags} confirmed={confirmed} busy={false} error=""
      preview={{ assetCount: count, newAssetCount: count, reusedCount: reused, trashedCount: count ? 2 : 0, allSkipped: !included.length, duplicates: count ? [{ sourceId: "example-asset", name: "暖色玻璃灯", targetName: "暖色玻璃灯", deleted: true }] : [] }}
      onChoice={(id, update) => { reset(); setChoices(previous => previous.map(choice => choice.id === id ? { ...choice, ...update } : choice)); }}
      onOrphans={value => { reset(); setOrphans(value); }} onUnusedTags={value => { reset(); setUnusedTags(value); }} onConfirmed={setConfirmed}
      onExecute={() => setNotice("已预览确认操作；未执行真实导入。 ")} onRecheck={() => { reset(); setNotice("已预览重新对比；未读取或修改现有数据。 "); }} /> : null}
    {view === "jobs" ? <>
      <BackupJobCard preview job={{ ...sample, kind: "export", state: "completed", stage: "completed", report: undefined, summary: { warnings: { excludedTrash: 6 } }, downloadUrl: "#design-preview" }} onRemove={() => setNotice("已预览清理操作；未删除真实文件。 ")} />
      <BackupJobCard preview job={{ ...sample, state: "completed", stage: "completed", report: undefined, result: { newAssets: 86, reusedAssets: 24, newProjects: 1, overwrittenProjects: 1, skippedProjects: 0 }, beforeUrl: "#design-preview" }} />
      <BackupJobCard preview job={{ ...sample, state: "failed", stage: "failed", report: undefined, summary: undefined, errorCode: "INSUFFICIENT_DISK_SPACE" }} />
      <EmptyState compact title="还没有备份任务" description="完成导出或上传后，可在任务记录中查看结果。" />
    </> : null}
    {view === "maintenance" ? <><div className="flex flex-wrap gap-2"><Button size="sm" onClick={() => setMember(value => !value)}>{member ? "切换为管理员" : "切换为成员"}</Button><Button size="sm" onClick={() => setPhase(value => value === "exporting" ? "recovery_required" : "exporting")}>切换恢复状态</Button><Badge>内联预览，不锁定页面</Badge></div><div className="flex justify-center bg-paper p-4"><BackupMaintenanceView admin={!member} phase={phase} elapsed={83}>{!member ? <BackupJobCard readOnly job={{ ...sample, kind: "export", state: phase, stage: phase, summary: undefined, report: undefined }} /> : null}</BackupMaintenanceView></div></> : null}
    {notice ? <InlineMessage tone="success">{notice}</InlineMessage> : null}
  </div>;
}
