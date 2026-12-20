import type { ReactNode } from "react";
import { Archive, CheckCircle2, Clock3, Download, ShieldCheck, Upload } from "lucide-react";
import { STAGE_LABELS, type BackupJob } from "../../../shared/backup-contracts.js";
import { Badge, Button, InlineMessage, ProgressBar, Spinner } from "../../ui";

export const backupStageLabel = (stage: string) => STAGE_LABELS[stage as keyof typeof STAGE_LABELS] ?? "正在处理";
const formatBytes = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
export function backupDate(value: string) {
  const date = new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(value) ? value : value.replace(" ", "T") + "Z");
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
}

export function BackupStats({ items }: { items: { label: string; value: ReactNode }[] }) {
  return <dl className="m-0 grid grid-cols-2 gap-3 rounded-md bg-surface-muted p-4 sm:grid-cols-4">
    {items.map(item => <div key={item.label} className="min-w-0"><dt className="text-xs text-muted">{item.label}</dt><dd className="m-0 mt-1 break-words text-lg font-semibold tabular-nums text-ink">{item.value}</dd></div>)}
  </dl>;
}

const ERRORS: Record<string, string> = {
  INSUFFICIENT_DISK_SPACE: "存储空间不足，请清理空间后重试。",
  CHECK_INTERRUPTED: "上次操作因服务中断而结束，可以重新开始。",
  RECOVERY_REQUIRED: "任务需要安全恢复，目前仍保持维护状态。",
  JOB_RECORD_INVALID: "任务记录无法读取，请检查服务器运行日志。",
};

export function BackupJobCard({ job, readOnly = false, removing = false, preview = false, onRemove }: {
  job: BackupJob; readOnly?: boolean; removing?: boolean; preview?: boolean; onRemove?: () => void;
}) {
  const completed = job.state === "completed", failed = job.state === "failed" || job.state === "recovery_required";
  const waiting = job.state === "awaiting_confirmation";
  const active = !completed && !failed && !waiting;
  const Icon = job.kind === "export" ? Archive : job.kind === "import" ? Upload : ShieldCheck;
  const title = job.kind === "export" ? "导出备份" : job.kind === "import" ? "导入备份" : "备份准备检查";
  const warnings = job.summary?.warnings;
  return (
    <article className="flex flex-col gap-3 rounded-md border border-line bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5"><span className="grid size-8 flex-none place-items-center rounded-md bg-surface-muted text-muted"><Icon size={16} aria-hidden /></span><div><h3 className="m-0 text-sm font-semibold text-ink">{title}</h3><time dateTime={job.createdAt} className="mt-0.5 block text-xs text-faint">{backupDate(job.createdAt)}</time></div></div>
        <Badge size="md" tone={completed ? "success" : failed ? "danger" : waiting ? "warning" : "sage"}>{active ? <Spinner size={11} /> : completed ? <CheckCircle2 size={11} aria-hidden /> : null}{backupStageLabel(job.stage)}</Badge>
      </div>
      {job.processedBytes > 0 ? <div className="flex flex-col gap-2"><p className="m-0 text-xs tabular-nums text-muted">已处理 {formatBytes(job.processedBytes)}</p>{active && job.totalBytes ? <ProgressBar value={job.processedBytes / job.totalBytes * 100} /> : null}</div> : null}
      {job.result?.newAssets !== undefined ? <BackupStats items={[
        { label: "新建素材记录", value: job.result.newAssets }, { label: "复用原文件", value: job.result.reusedAssets ?? 0 },
        { label: "新建项目", value: job.result.newProjects ?? 0 }, { label: "覆盖项目", value: job.result.overwrittenProjects ?? 0 },
      ]} /> : null}
      {typeof job.result?.skippedProjects === "number" && !job.result.noChanges ? <p className="m-0 text-xs text-muted">跳过项目 {job.result.skippedProjects} 个</p> : null}
      {typeof job.result?.jobFreeBytes === "number" && typeof job.result.mediaFreeBytes === "number" ? <p className="m-0 text-sm text-muted">备份目录可用 {formatBytes(job.result.jobFreeBytes)} · 素材目录可用 {formatBytes(job.result.mediaFreeBytes)}</p> : null}
      {job.result?.noChanges ? <InlineMessage tone="success">本次未导入任何项目、素材或标签。</InlineMessage> : null}
      {warnings && (warnings.excludedTrash || warnings.excludedExamples) ? <p className="m-0 text-xs text-muted">已排除回收站素材 {warnings.excludedTrash ?? 0} 个、开发示例 {warnings.excludedExamples ?? 0} 个。</p> : null}
      {warnings?.detachedFrameItems ? <InlineMessage tone="warning">{warnings.detachedFrameItems} 个元素引用的 Frame 已不存在，将保留元素和坐标，仅解除失效归属。</InlineMessage> : null}
      {warnings?.droppedLegacyDimensionValues ? <InlineMessage tone="warning">已忽略 {warnings.droppedLegacyDimensionValues} 条无所属项目素材的旧维度值。</InlineMessage> : null}
      {warnings?.cleanupFailed ? <InlineMessage tone="warning">任务已结束，但导出临时数据库未能清理，请检查服务器任务目录的写入权限。</InlineMessage> : null}
      {job.errorCode ? <InlineMessage tone="error">{ERRORS[job.errorCode] || job.errorMessage || "操作未完成，请检查服务器运行日志。"}</InlineMessage> : null}
      {!readOnly && (job.downloadUrl || job.beforeUrl || onRemove) ? <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-3">
        {onRemove ? <Button size="sm" variant="ghost" loading={removing} className="mr-auto" onClick={onRemove}>清理文件</Button> : null}
        {job.beforeUrl ? <DownloadLink href={job.beforeUrl} preview={preview}>覆盖前备份</DownloadLink> : null}
        {job.downloadUrl ? <DownloadLink href={job.downloadUrl} preview={preview}>下载备份</DownloadLink> : null}
      </div> : null}
    </article>
  );
}

function DownloadLink({ href, preview, children }: { href: string; preview: boolean; children: ReactNode }) {
  if (preview) return <Button size="sm" disabled icon={<Download size={13} aria-hidden />}>{children}</Button>;
  return <a href={href} className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-line bg-white px-2.5 text-xs font-medium text-ink no-underline transition-colors hover:border-line-strong hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"><Download size={13} aria-hidden />{children}</a>;
}

export function BackupMaintenanceView({ admin, phase, elapsed, children, onLogout }: {
  admin: boolean; phase: string; elapsed?: number; children?: ReactNode; onLogout?: () => void;
}) {
  return <section className="w-full max-w-xl bg-surface p-6 shadow-xl sm:p-8">
    <div className="mb-5 flex items-center justify-between gap-3"><span className="grid size-11 place-items-center rounded-full bg-sage-soft text-sage"><ShieldCheck size={23} aria-hidden /></span><Badge tone={phase === "recovery_required" ? "warning" : "sage"} size="md">{phase === "recovery_required" ? "等待安全恢复" : "维护中"}</Badge></div>
    <h1 className="m-0 font-display text-3xl font-medium leading-tight text-ink">素材库正在维护</h1>
    <p className="mb-0 mt-2 text-sm leading-relaxed text-muted">{admin ? "任务正在服务器上执行，当前可以查看进度或退出登录。完成后将自动恢复使用。" : "管理员正在备份或导入数据，暂时无法操作。完成后将自动恢复使用。"}</p>
    <div className="my-5 flex flex-col gap-3 border-y border-line-soft py-4" role="status">
      <div className="flex items-center gap-2 text-sm font-medium text-ink">{phase === "recovery_required" ? <Clock3 size={15} className="text-warning" aria-hidden /> : <Spinner size={15} />}{backupStageLabel(phase)}</div>
      {typeof elapsed === "number" ? <span className="text-xs tabular-nums text-muted">已用时 {Math.floor(elapsed / 60)} 分 {elapsed % 60} 秒</span> : null}
    </div>
    {children}
    {onLogout ? <div className="mt-5 flex justify-end"><Button variant="ghost" onClick={onLogout}>退出登录</Button></div> : null}
  </section>;
}
