import { useId, useRef } from "react";
import { Archive, Check, FileArchive, FolderOpen, Upload } from "lucide-react";
import { Badge, Button, Checkbox, EmptyState, InlineMessage, ProgressBar, cn } from "../../ui";

export type BackupProject = { id: string; name: string; assetCount: number; archivedAt?: string };
export type BackupTab = "export" | "import" | "history";

export function ExportBackupForm({ projects, scope, selected, busy, onScope, onSelect, onSubmit }: {
  projects: BackupProject[]; scope: "all" | "projects"; selected: string[]; busy: boolean;
  onScope: (scope: "all" | "projects") => void;
  onSelect: (id: string, checked: boolean, range: boolean) => void;
  onSubmit: () => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-5">
      <fieldset className="m-0 min-w-0 border-0 p-0" disabled={busy}>
        <legend className="mb-2 text-sm font-medium text-ink-label">备份范围</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {([
            ["all", "全部数据与项目", "包括未加入项目的素材", Archive],
            ["projects", "选择项目", "仅包含所选项目及关联素材", FolderOpen],
          ] as const).map(([value, title, description, Icon]) => (
            <label key={value} className={cn(
              "relative flex cursor-pointer items-start gap-3 rounded-md border p-4 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60",
              scope === value ? "border-sage bg-sage-wash" : "border-line bg-white hover:border-line-strong",
            )}>
              <input className="sr-only" type="radio" name={id} value={value} checked={scope === value} onChange={() => onScope(value)} />
              <Icon size={18} aria-hidden className={scope === value ? "mt-0.5 flex-none text-sage" : "mt-0.5 flex-none text-faint"} />
              <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-ink">{title}</span><span className="mt-1 block text-xs text-muted">{description}</span></span>
              <span className={cn("mt-0.5 grid size-4 flex-none place-items-center rounded-full border", scope === value ? "border-sage bg-sage text-white" : "border-line-strong")}><Check size={10} aria-hidden className={scope === value ? "" : "invisible"} /></span>
            </label>
          ))}
        </div>
      </fieldset>
      {scope === "projects" ? (
        <section className="flex flex-col gap-2" aria-label="选择备份项目">
          <div className="flex items-center justify-between gap-3 text-xs text-muted"><span>可包含归档项目 · Shift 连续选择</span><Badge tone="sage">已选 {selected.length} / {projects.length}</Badge></div>
          <div className="max-h-56 overflow-y-auto rounded-md border border-line bg-white">
            {projects.length ? projects.map(project => (
              <div key={project.id} className="border-b border-line-soft px-3 py-3 last:border-0">
                <Checkbox checked={selected.includes(project.id)} disabled={busy} wrapperClassName="w-full" onChange={event => onSelect(project.id, event.target.checked, Boolean((event.nativeEvent as MouseEvent).shiftKey))}
                  label={<span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2"><span className="flex min-w-0 items-center gap-2"><span className="break-words font-medium text-ink">{project.name}</span>{project.archivedAt ? <Badge>已归档</Badge> : null}</span><span className="text-xs tabular-nums text-faint">{project.assetCount} 个素材</span></span>} />
              </div>
            )) : <EmptyState compact icon={<FolderOpen size={22} />} title="暂无项目" description="可以选择“全部数据与项目”，备份未加入项目的素材。" />}
          </div>
        </section>
      ) : null}
      <div className="rounded-md bg-surface-muted px-4 py-3 text-xs leading-relaxed text-muted">
        <p className="m-0 font-medium text-ink-label">备份包含项目、素材文件及其组织数据。</p>
        <p className="mb-0 mt-1">不包含账号、公告、回收站素材或开发示例。打包完成后即可继续使用，下载不会延长维护。</p>
      </div>
      <InlineMessage tone="warning">打包期间所有成员将暂停操作；正在进行的上传和视频转码会先安全完成。</InlineMessage>
      <div className="flex justify-end border-t border-line-soft pt-4">
        <Button variant="primary" icon={<Archive size={14} aria-hidden />} loading={busy} disabled={scope === "projects" && !selected.length} onClick={onSubmit}>开始导出</Button>
      </div>
    </div>
  );
}

export function BackupFilePicker({ busy, progress, fileName, onFile }: {
  busy: boolean; progress: number | null; fileName?: string; onFile: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col gap-4">
      <ol className="m-0 grid list-none grid-cols-3 gap-3 border-b border-line-soft p-0 pb-4 text-xs text-muted" aria-label="导入步骤">
        {["上传备份", "校验与对比", "确认导入"].map((label, index) => <li key={label} className="flex items-center gap-2"><span className="grid size-5 flex-none place-items-center rounded-full bg-surface-muted text-ink-label">{index + 1}</span>{label}</li>)}
      </ol>
      <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-line-strong bg-white px-5 py-7 text-center">
        <span className="grid size-11 place-items-center rounded-full bg-sage-soft text-sage"><FileArchive size={22} aria-hidden /></span>
        <div><h3 className="m-0 text-md font-semibold text-ink">选择备份文件</h3><p className="mb-0 mt-1 text-sm text-muted">上传从素材库导出的 ZIP 文件，校验通过后再选择导入方式。</p></div>
        <input ref={input} type="file" accept=".zip,application/zip" className="hidden" tabIndex={-1} aria-label="备份ZIP文件" disabled={busy} onChange={event => { const file = event.target.files?.[0]; if (file) onFile(file); event.target.value = ""; }} />
        <Button icon={<Upload size={14} aria-hidden />} disabled={busy} onClick={() => input.current?.click()}>{busy ? "正在上传" : "选择 ZIP 文件"}</Button>
        {fileName ? <span className="max-w-full break-all text-xs text-muted">{fileName}</span> : null}
      </div>
      {progress !== null ? <div className="flex flex-col gap-2" role="status"><div className="flex justify-between text-xs text-muted"><span>{progress < 100 ? "正在上传备份" : "上传完成，等待服务器校验"}</span><span className="tabular-nums">{progress}%</span></div><ProgressBar value={progress} size="md" /></div> : null}
      <p className="m-0 text-xs leading-relaxed text-muted">上传和校验期间可以正常使用素材库。确认导入前不会改动现有项目；覆盖前会自动备份，账号和公告保留。</p>
    </div>
  );
}
