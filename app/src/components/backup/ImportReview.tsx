import { useId } from "react";
import { ArrowRight, CheckCircle2, RotateCcw } from "lucide-react";
import type { BackupJob } from "../../../shared/backup-contracts.js";
import { Badge, Button, Checkbox, Field, InlineMessage, Select, Spinner } from "../../ui";
import { BackupStats, backupDate } from "./BackupTask";

export type ImportDecision = { id: string; action: string; targetId?: string };
export type ImportPreview = {
  assetCount: number; newAssetCount: number; reusedCount: number; trashedCount: number; allSkipped: boolean;
  duplicates: Array<{ sourceId: string; name: string; targetName: string; deleted: boolean }>;
};
type Report = NonNullable<BackupJob["report"]>;
type Project = Report["projects"][number];
type ProjectDetails = Pick<Project, "name" | "description" | "assetCount" | "pageCount" | "dimensionCount" | "canvasCount" | "pageRevision" | "contentUpdatedAt">;

function ProjectDetailsView({ project, label }: { project: ProjectDetails; label: string }) {
  return <div className="min-w-0 rounded-md bg-surface-muted p-3">
    <p className="m-0 text-xs text-faint">{label}</p><p className="mb-0 mt-1 break-words text-sm font-semibold text-ink">{project.name}</p>
    <p className="mb-0 mt-2 text-xs leading-relaxed text-muted">{project.assetCount} 个素材 · {project.pageCount} 个 Page · {project.dimensionCount} 个维度 · {project.canvasCount} 个画板</p>
    {project.description ? <p className="mb-0 mt-1 break-words text-xs text-muted">{project.description}</p> : null}
    <p className="mb-0 mt-2 text-xs text-faint">已知更新时间 {backupDate(project.contentUpdatedAt)}<br />Page 累计修订 {project.pageRevision}</p>
  </div>;
}

export function ImportReview({ job, choices, orphans, unusedTags, confirmed, preview, busy, disabled, error, onChoice, onOrphans, onUnusedTags, onConfirmed, onExecute, onRecheck }: {
  job: BackupJob; choices: ImportDecision[]; orphans: boolean; unusedTags: boolean; confirmed: boolean;
  preview: ImportPreview | null; busy: boolean; disabled?: boolean; error: string;
  onChoice: (id: string, update: Partial<ImportDecision>) => void;
  onOrphans: (value: boolean) => void; onUnusedTags: (value: boolean) => void; onConfirmed: (value: boolean) => void;
  onExecute: () => void; onRecheck: () => void;
}) {
  const id = useId(), report = job.report!;
  const allSkipped = report.projects.length > 0 && choices.length === report.projects.length && choices.every(choice => choice.action === "skip");
  const overwriteCount = choices.filter(choice => choice.action === "overwrite").length;
  const ready = choices.length === report.projects.length && choices.every(choice => choice.action !== "overwrite" || Boolean(choice.targetId));
  return <section className="flex flex-col gap-4" aria-label="确认导入范围">
    <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2 text-sm font-semibold text-ink"><CheckCircle2 size={16} className="text-success" aria-hidden />备份校验通过</div><Badge tone="sage" size="md">第 2 步 · 核对导入内容</Badge></div>
    <BackupStats items={[{ label: "包内项目", value: report.projects.length }, { label: "包内素材", value: report.assetCount }, { label: "原本无项目素材", value: report.orphanCount }, { label: "未使用标签", value: report.unusedTagCount }]} />
    {job.summary?.warnings?.detachedFrameItems ? <InlineMessage tone="warning">{job.summary.warnings.detachedFrameItems} 个元素引用的 Frame 已不存在。导入保留元素和原坐标，仅解除失效归属。</InlineMessage> : null}
    {job.summary?.warnings?.droppedLegacyDimensionValues ? <InlineMessage tone="warning">{job.summary.warnings.droppedLegacyDimensionValues} 条旧维度值对应的素材已不属于项目，导入时会忽略这些历史值。</InlineMessage> : null}
    <div className="flex flex-col gap-3">
      {report.projects.map((project, index) => {
        const choice = choices.find(item => item.id === project.id);
        return <article key={project.id} className="min-w-0 rounded-md border border-line bg-white p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="m-0 min-w-0 break-words text-sm font-semibold text-ink">{index + 1}. {project.name}</h3>{project.archivedAt ? <Badge>已归档</Badge> : null}</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <ProjectDetailsView project={project} label="备份中的项目" />
            <div className="flex min-w-0 flex-col gap-2">
              {project.candidates.length ? project.candidates.map(candidate => <div key={candidate.id}><ProjectDetailsView project={candidate} label="当前素材库中的候选" /><p className="mb-0 mt-1 px-1 text-xs text-muted">{candidate.match === "id" ? "同一项目编号" : candidate.match === "origin" ? "同一来源的项目" : "名称相同，来源不同"}</p></div>) : <div className="flex h-full flex-col justify-center rounded-md border border-dashed border-line px-4 py-5 text-sm text-muted"><p className="m-0 font-medium text-ink-label">未找到对应项目</p><p className="mb-0 mt-1 text-xs">可以新建项目，也可以跳过。</p></div>}
            </div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="处理方式" htmlFor={`${id}-${index}-action`}><Select id={`${id}-${index}-action`} disabled={busy} value={choice?.action ?? "skip"} onChange={event => onChoice(project.id, { action: event.target.value })}><option value="copy">{project.candidates.length ? "新建副本" : "新建项目"}</option><option value="skip">跳过此项目</option>{project.candidates.length ? <option value="overwrite">覆盖目标项目</option> : null}</Select></Field>
            {choice?.action === "overwrite" && project.candidates.length > 1 ? <Field label="覆盖目标" htmlFor={`${id}-${index}-target`}><Select id={`${id}-${index}-target`} disabled={busy} value={choice.targetId ?? ""} onChange={event => onChoice(project.id, { targetId: event.target.value })}><option value="">请选择唯一目标</option>{project.candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} · {candidate.id}</option>)}</Select></Field> : null}
          </div>
        </article>;
      })}
    </div>
    {report.projects.some(project => project.candidates.length) ? <p className="m-0 text-xs text-faint">时间按本地时区显示，仅包含项目和画板已记录的更新；请结合内容数量核对，不要仅据此判断新旧。</p> : null}
    {report.orphanCount || report.unusedTagCount ? <fieldset disabled={busy || allSkipped} className="m-0 flex min-w-0 flex-col gap-3 rounded-md border border-line p-4"><legend className="px-1 text-sm font-medium text-ink-label">额外内容</legend>{report.orphanCount ? <Checkbox checked={orphans} onChange={event => onOrphans(event.target.checked)} label={`导入原本无项目的素材（${report.orphanCount} 个）`} /> : null}{report.unusedTagCount ? <Checkbox checked={unusedTags} onChange={event => onUnusedTags(event.target.checked)} label={`导入原本未使用的标签（${report.unusedTagCount} 个）`} /> : null}</fieldset> : null}
    {preview ? <div className="flex flex-col gap-3"><BackupStats items={[{ label: "本次素材记录", value: preview.assetCount }, { label: "将新建素材记录", value: preview.newAssetCount }, { label: "可复用目标原文件", value: preview.reusedCount }, { label: "其中来自回收站文件", value: preview.trashedCount }]} />{preview.trashedCount ? <InlineMessage tone="warning">{preview.trashedCount} 个可复用原文件只存在于回收站；导入会新建正常素材记录并复用其文件，回收站里的旧记录仍保持删除。</InlineMessage> : null}{preview.duplicates.length ? <details className="rounded-md border border-line bg-white px-3 py-2.5"><summary className="cursor-pointer text-sm text-ink-label">查看可复用底层文件的素材 · 最多 100 条</summary><ul className="m-0 mt-3 max-h-40 list-none space-y-2 overflow-y-auto p-0">{preview.duplicates.map(item => <li key={item.sourceId} className="flex flex-wrap items-center gap-2 text-xs text-muted"><span className="break-all">{item.name}</span><ArrowRight size={11} aria-hidden /><span className="break-all">{item.targetName}</span>{item.deleted ? <Badge tone="warning">目标在回收站</Badge> : null}</li>)}</ul></details> : null}</div> : ready && !error ? <div className="flex items-center gap-2 text-xs text-muted" role="status"><Spinner size={13} />正在计算本次导入范围…</div> : null}
    <InlineMessage tone={overwriteCount ? "warning" : "info"}>{allSkipped ? "所有项目均已跳过。本次直接结束，不导入素材或标签。" : overwriteCount ? `将覆盖 ${overwriteCount} 个项目。覆盖前自动备份；原有但包内没有的项目引用会被移除，素材本体保留。` : "确认后进入全站维护。重复素材保留当前信息，账号和公告保持不变。"}</InlineMessage>
    {!allSkipped ? <Checkbox disabled={busy} checked={confirmed} onChange={event => onConfirmed(event.target.checked)} label={report.projects.length ? "我已核对处理方式及素材范围，确认导入" : "此备份没有项目，我已核对额外内容的导入范围"} /> : null}
    {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
    <div className="flex flex-wrap justify-end gap-2 border-t border-line-soft pt-4"><Button variant="ghost" disabled={busy} onClick={onRecheck} icon={<RotateCcw size={13} aria-hidden />}>重新对比</Button><Button variant={overwriteCount ? "danger" : "primary"} loading={busy} disabled={disabled || !ready || !preview || (!allSkipped && !confirmed)} onClick={onExecute}>{allSkipped ? "全部跳过并结束" : overwriteCount ? "确认覆盖并导入" : "确认导入"}</Button></div>
  </section>;
}
